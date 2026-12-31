import { createHmac } from 'node:crypto'
import { join } from 'node:path'
import { captureFiles } from '../capture/checkpoint-capture'
import { CheckpointIndex } from '../storage/checkpoint-index'
import { readAgentHistory } from './history'
import { previewRestore, type RestoreSelection, type RestorePreview } from '../restore/preview'
import { confirmRestore } from '../restore/restore'
import type { Boundary } from '../restore/transaction'
import { readStoragePolicy } from '../storage/storage-policy'

/** Whole-turn/session rewind is allowed only while the recorded end state is still current. */
export async function resolveAgentRestore(project: string, store: string, key: Buffer, selection: RestoreSelection): Promise<RestoreSelection> {
  if (selection.kind !== 'turn' && selection.kind !== 'session') return selection
  const history = await readAgentHistory(store, key)
  const sessions = history.sessions.filter(s => s.id === selection.id)
  const matches = history.sessions.flatMap(s => s.turns.filter(t => t.id === selection.id))
  const session = selection.kind === 'session' ? sessions[0] : undefined
  if (selection.kind === 'session' && (!session?.endedAt || sessions.length !== 1) || selection.kind === 'turn' && matches.length !== 1)
    throw new Error('Session or turn is unavailable')
  const turns = session ? session.turns : matches
  if (!turns.length || turns.some(t => t.status !== 'complete' || !t.endedAt || !t.before || !t.after || t.reasons.length))
    throw new Error('Incomplete or ambiguous history')
  const first = turns[0], last = turns.at(-1)!
  const entries = await (await CheckpointIndex.open(join(store, 'index'), key)).list()
  const before = entries.find(e => e.id === first.before), after = entries.find(e => e.id === last.after)
  if (!before || !after) throw new Error('Required checkpoint unavailable')
  const sameState = (left: string | null, right: string | null) => {
    const a = entries.find(e => e.id === left), b = entries.find(e => e.id === right)
    if (!a || !b) return false
    const files = (value: typeof a.files) => JSON.stringify(Object.entries(value).sort())
    const skipped = (value: typeof a.skipped) => JSON.stringify((value ?? []).slice().sort((x, y) => x.path.localeCompare(y.path)))
    return files(a.files) === files(b.files) && skipped(a.skipped) === skipped(b.skipped)
  }
  for (let i = 0; i < turns.length; i++) {
    const turn = turns[i]
    if (i && !sameState(turns[i - 1].after, turn.before)) throw new Error('Unattributed changes between turns')
    let state = turn.before
    for (const action of turn.actions) {
      if (!action.endedAt || !sameState(state, action.before)) throw new Error('Unattributed changes between actions')
      state = action.after
    }
    if (!sameState(state, turn.after)) throw new Error('Unattributed changes during the turn')
  }
  const state = await captureFiles(project, async (_name, bytes) =>
    createHmac('sha256', key).update('flashback-blob-v1\0').update(bytes).digest('hex'), { concurrency: 24, policy: await readStoragePolicy(store, key) })
  const ordered = (files: Record<string, string>) => JSON.stringify(Object.entries(files).sort())
  const warnings = (items: Array<{ path: string; reason: string }>) => JSON.stringify(items.slice().sort((a, b) =>
    a.path.localeCompare(b.path) || a.reason.localeCompare(b.reason)))
  if (!state.complete || ordered(state.files) !== ordered(after.files) || warnings(state.skipped) !== warnings(after.skipped ?? []))
    throw new Error('Files changed after the recorded turn. Rewind is blocked.')
  return { kind: 'checkpoint', checkpoint: before.id }
}
export async function previewAgentRestore(project: string, store: string, key: Buffer, selection: RestoreSelection) {
  return previewRestore(project, store, key, await resolveAgentRestore(project, store, key, selection))
}
export async function confirmAgentRestore(project: string, store: string, key: Buffer, selection: RestoreSelection, preview: RestorePreview, boundary?: Boundary) {
  return confirmRestore(project, store, key, await resolveAgentRestore(project, store, key, selection), preview, true, boundary)
}
