import { join } from 'node:path'
import { captureIncremental } from '../capture/incremental'
import { reconcileCapture } from '../capture/reconcile'
import { CheckpointIndex } from '../storage/checkpoint-index'
import { readAgentHistory, writeAgentHistory, recordUnknownChanges } from './history'

/** Caller serializes with hook captures and all other vault writes. */
export async function captureUnknownChanges(project: string, store: string, key: Buffer, paths: string[] | null, force = false): Promise<boolean> {
  const history = await readAgentHistory(store, key)
  const pending = history.sessions.some(s => s.turns.some(t => !t.endedAt && t.actions.some(a => !a.endedAt)))
  if (pending && !force) return false
  const delta = paths === null
    ? await reconcileCapture(project, store, key, undefined, true)
    : await captureIncremental(project, store, key, paths, undefined, true)
  if ('reconcileRequired' in delta && delta.reconcileRequired && !delta.reconciled) {
    return captureUnknownChanges(project, store, key, null, force)
  }
  if (!delta.created) return true
  await (await CheckpointIndex.open(join(store, 'index'), key)).setPinned(delta.checkpoint, true)
  recordUnknownChanges(history, delta.checkpoint, delta.changed)
  await writeAgentHistory(store, key, history)
  return true
}
