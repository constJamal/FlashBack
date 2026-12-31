import { randomUUID } from 'node:crypto'
import type { Checkpoint } from '../storage/checkpoint-index'
import type { RestoreJournal } from '../restore/journal'
const validCheckpointId = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value)

export type Branch = { id: string; name: string; from: string | null; afterRestore?: string }
export type BranchView = { id: string; name: string; from: string | null; head: string; active: boolean }
export function validBranchName(name: unknown): name is string {
  return typeof name === 'string' && name.trim() === name && name.length > 0 && name.length <= 80 && !/[\x00-\x1f\x7f]/.test(name)
}
export function pendingBranchEvent(records: Checkpoint[], journal?: RestoreJournal | null): boolean {
  const event = journal?.history.at(-1)
  return Boolean(event && !records.some(r => r.branch?.afterRestore === event.id || r.unknownAfterRestore === event.id))
}
export function validateBranch(value: Branch): void {
  if (!value || !validCheckpointId(value.id) || !validBranchName(value.name) ||
    (value.from !== null && !validCheckpointId(value.from)) ||
    (value.afterRestore !== undefined && !validCheckpointId(value.afterRestore))) throw new Error('Invalid branch metadata')
}
/** Legacy roots supply stable IDs. Missing parents remain unclassified. */
export function branchMap(records: Checkpoint[]): Map<string, Branch | null> {
  const byId = new Map(records.map(r => [r.id, r])), result = new Map<string, Branch | null>()
  for (const entry of records) {
    const chain: Checkpoint[] = [], seen = new Set<string>()
    let cursor: Checkpoint | undefined = entry, branch: Branch | null = null
    while (cursor) {
      if (result.has(cursor.id)) { branch = result.get(cursor.id)!; break }
      if (seen.has(cursor.id)) throw new Error('Cyclic branch history')
      seen.add(cursor.id); chain.push(cursor)
      if (cursor.branch) { validateBranch(cursor.branch); branch = cursor.branch; break }
      if (cursor.unknownAfterRestore) break
      if (!cursor.parent) { branch = { id: cursor.id, name: 'Main', from: null }; break }
      cursor = byId.get(cursor.parent)
    }
    for (const item of chain) result.set(item.id, branch)
  }
  const definitions = new Map<string, Branch>()
  for (const [checkpoint, branch] of result) {
    if (!branch) continue
    const prior = definitions.get(branch.id)
    if (prior && (prior.name !== branch.name || prior.from !== branch.from)) throw new Error('Conflicting branch metadata')
    if (!prior && branch.from) {
      let cursor = byId.get(checkpoint), found = false
      const seen = new Set<string>()
      while (cursor && !seen.has(cursor.id)) {
        if (cursor.id === branch.from) { found = true; break }
        seen.add(cursor.id); cursor = cursor.parent ? byId.get(cursor.parent) : undefined
      }
      if (!found) throw new Error('Unknown branch origin')
    }
    definitions.set(branch.id, branch)
  }
  return result
}
/** A completed restore supplies the only evidence for a fork. */
export function nextBranch(records: Checkpoint[], journal: RestoreJournal | null, id: string, safety: boolean): { parent: string | null; branch?: Branch; unknownAfterRestore?: string } {
  const last = records.at(-1)
  if (!last) return { parent: null, branch: { id, name: 'Main', from: null } }
  const map = branchMap(records), event = journal?.history.at(-1)
  const consumed = event && records.some(r => r.branch?.afterRestore === event.id || r.unknownAfterRestore === event.id)
  const target = event?.targetCheckpoint
  if (event && !target && !consumed) return { parent: null, ...(!safety ? { unknownAfterRestore: event.id } : {}) }
  if (target && !consumed) {
    const base = records.find(r => r.id === target), inherited = map.get(target)
    if (!base) throw new Error('Restore ancestry unavailable')
    if (safety) return { parent: target, ...(inherited ? { branch: inherited } : {}) }
    const names = new Set([...map.values()].map(b => b?.name))
    let n = 1
    while (names.has('Branch ' + n)) n++
    return { parent: target, branch: { id: randomUUID(), name: 'Branch ' + n, from: target, afterRestore: event.id } }
  }
  const branch = map.get(last.id)
  return { parent: last.id, ...(branch ? { branch } : {}) }
}
export function branchViews(records: Checkpoint[], journal?: RestoreJournal | null): BranchView[] {
  const map = branchMap(records), branches = new Map<string, BranchView>()
  for (const entry of records) {
    const b = map.get(entry.id)
    if (!b) continue
    branches.set(b.id, { id: b.id, name: b.name, from: b.from, head: entry.id, active: false })
  }
  const last = records.at(-1), event = journal?.history.at(-1)
  const consumed = event && records.some(r => r.branch?.afterRestore === event.id || r.unknownAfterRestore === event.id)
  const active = event && !consumed ? (event.targetCheckpoint ? map.get(event.targetCheckpoint) : null) : last && map.get(last.id)
  if (active && branches.has(active.id)) branches.get(active.id)!.active = true
  return [...branches.values()]
}
/** Once a fork exists, retain every branch head and its recorded origin. */
export function branchReferences(records: Checkpoint[], journal?: RestoreJournal | null): string[] {
  const refs = new Set<string>()
  if (records.some(r => r.branch?.from)) {
    for (const branch of branchViews(records, journal)) { refs.add(branch.head); if (branch.from) refs.add(branch.from) }
  }
  for (const event of journal?.history ?? []) {
    refs.add(event.safety)
    if (event.targetCheckpoint) refs.add(event.targetCheckpoint)
  }
  const latest = journal?.history.at(-1)
  if (latest) for (const entry of records) if (entry.branch?.afterRestore === latest.id || entry.unknownAfterRestore === latest.id) refs.add(entry.id)
  if (journal?.pending) refs.add(journal.pending.safety)
  return [...refs]
}
