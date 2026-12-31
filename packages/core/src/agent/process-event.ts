import { createHash } from 'node:crypto'
import { readAgentHistory, writeAgentHistory, applyAgentEvent, recordUnknownChanges, type CaptureEvidence } from './history'
import type { HookEvent } from '../../../adapters/src/contracts'
import { captureIncremental } from '../capture/incremental'
import { reconcileCapture } from '../capture/reconcile'
import { CheckpointIndex } from '../storage/checkpoint-index'
import { join } from 'node:path'

/** The caller owns the storage queue for this entire operation. */
export async function processAgentEvent(project: string, store: string, key: Buffer, event: HookEvent, deadline = Infinity,
  testHooks: { beforeCapture?: () => Promise<void> } = {}): Promise<boolean> {
  const history = await readAgentHistory(store, key)
  const prior = history.seen.find(item => item.id === event.eventId)
  if (prior) {
    const fingerprint = createHash('sha256').update(JSON.stringify(event)).digest('hex')
    if (prior.fingerprint !== fingerprint) throw new Error('Conflicting event')
    return prior.durable === true
  }
  let evidence: CaptureEvidence = { checkpoint: null, verified: false }
  try {
    if (Date.now() >= deadline) throw new Error('Capture deadline exceeded')
    await testHooks.beforeCapture?.()
    if (event.type === 'prompt.started' || event.type === 'turn.ended') {
      const result = await reconcileCapture(project, store, key, event.turnId, true)
      if (result.created && result.hadPrevious) recordUnknownChanges(history, result.checkpoint, result.changed)
      evidence = { checkpoint: result.checkpoint, verified: result.verified }
    } else if ((event.type === 'action.before' || event.type === 'action.after') && event.paths?.length) {
      const result = await captureIncremental(project, store, key, event.paths, event.turnId)
      evidence = { checkpoint: result.checkpoint, verified: !result.reconcileRequired }
    }
    // Pin before publishing history so cleanup cannot remove a referenced checkpoint.
    if (evidence.checkpoint) {
      await (await CheckpointIndex.open(join(store, 'index'), key)).setPinned(evidence.checkpoint, true)
    }
  } catch {
    // Persist the gap when possible. A storage failure must never become a durable receipt.
    evidence = { checkpoint: null, verified: false }
  }
  if (Date.now() >= deadline) evidence = { checkpoint: null, verified: false }
  const accepted = applyAgentEvent(history, event, evidence)
  const needsCapture = event.type.startsWith('action.') || event.type === 'prompt.started' || event.type === 'turn.ended'
  const receipt = history.seen.find(item => item.id === event.eventId)
  if (receipt) receipt.durable = accepted && (!needsCapture || evidence.verified)
  await writeAgentHistory(store, key, history)
  const reopened = await readAgentHistory(store, key)
  if (JSON.stringify(reopened) !== JSON.stringify(history)) throw new Error('History verification failed')
  if (Date.now() >= deadline) {
    if (receipt) receipt.durable = false
    const turn = history.sessions.find(s => s.id === event.sessionId)?.turns.find(t => t.id === event.turnId)
    if (turn) {
      turn.status = 'incomplete'
      if (!turn.reasons.includes('Capture exceeded the hook deadline')) turn.reasons.push('Capture exceeded the hook deadline')
    }
    await writeAgentHistory(store, key, history)
    return false
  }
  if (event.type.startsWith('action.') || event.type === 'prompt.started' || event.type === 'turn.ended') return accepted && evidence.verified
  return accepted
}
