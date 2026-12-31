import type { Checkpoint } from '../storage/checkpoint-index'
import type { AgentHistory } from '../agent/history'
import type { RestoreJournal } from '../restore/journal'
import { legacyPolicy, protectedPath } from '../storage/storage-policy'
import { validRestorePath } from '../restore/paths'
import { branchMap, branchViews, type BranchView } from './branches'

export type FileChange = { path: string; kind: 'added' | 'modified' | 'deleted' | 'unchanged' | 'excluded'; reason?: string }
export type HistoryContext = { session: string; turn?: string; action?: string }
export type TimelineEntry = {
  id: string; projectId: string; createdAt: string; parent: string | null
  parentState: 'root' | 'known' | 'missing' | 'unknown'; children: string[]; order: number
  status: 'complete' | 'complete-with-warnings' | 'unknown'; warnings: Checkpoint['skipped']
  changedFiles: number | null; fileCount: number; contexts: HistoryContext[]; incomplete: boolean; branchId: string | null
  source: 'manual' | 'agent' | 'unknown' | 'safety'
}
export type HistoryEvent = { id: string; kind: 'restore' | 'undo' | 'redo' | 'unknown'; createdAt: string | null; checkpoint: string | null }

/** A missing or excluded path never supplies evidence of deletion. */
export function compareFiles(current: Checkpoint, parent?: Checkpoint): FileChange[] {
  const names = new Set([...Object.keys(current.files), ...Object.keys(parent?.files ?? {}), ...(current.skipped ?? []).map(s => s.path)])
  const skipped = [...(current.skipped ?? []), ...(parent?.skipped ?? [])]
  const policies = [current.policy ?? legacyPolicy(), ...(parent ? [parent.policy ?? legacyPolicy()] : [])]
  return [...names].sort((a, b) => a.localeCompare(b)).map(path => {
    const skip = skipped.find(s => s.path === '.' || path === s.path || path.startsWith(s.path + '/'))
    if (!validRestorePath(path) || skip || protectedPath(path, policies))
      return { path, kind: 'excluded', reason: skip?.reason ?? 'Excluded or unsupported path' }
    const next = current.files[path], prior = parent?.files[path]
    const kind = next && prior ? next === prior ? 'unchanged' : 'modified' : next ? 'added' : prior ? 'deleted' : 'excluded'
    return { path, kind }
  })
}

/** Index order breaks timestamp ties. Missing links remain explicitly unknown. */
export function buildTimeline(projectId: string, records: Checkpoint[], agent?: AgentHistory, journal?: RestoreJournal | null): {
  entries: TimelineEntry[]; events: HistoryEvent[]; branches: BranchView[]; cursor: string | null
} {
  const byId = new Map<string, Checkpoint>()
  for (const record of records) {
    if (!record || !/^[a-f0-9-]{36}$/.test(record.id) || byId.has(record.id) ||
      !Number.isFinite(Date.parse(record.createdAt)) || (record.parent !== null && typeof record.parent !== 'string') ||
      !Array.isArray(record.deleted) || (record.skipped !== undefined && (!Array.isArray(record.skipped) ||
        record.skipped.some(s => !s || typeof s.path !== 'string' || typeof s.reason !== 'string'))) ||
      !record.files || typeof record.files !== 'object' || Array.isArray(record.files) ||
      Object.entries(record.files).some(([p, id]) => !validRestorePath(p) || !/^[a-f0-9]{64}$/.test(id)))
      throw new Error('Invalid checkpoint history')
    byId.set(record.id, record)
  }
  // Cycles cannot be interpreted as ancestry.
  const visited = new Set<string>()
  for (const record of records) {
    const chain = new Set<string>()
    let cursor: Checkpoint | undefined = record
    while (cursor && !visited.has(cursor.id)) {
      if (chain.has(cursor.id)) throw new Error('Cyclic checkpoint history')
      chain.add(cursor.id); cursor = cursor.parent ? byId.get(cursor.parent) : undefined
    }
    for (const id of chain) visited.add(id)
  }
  const contexts = new Map<string, HistoryContext[]>()
  const incomplete = new Set<string>()
  const add = (id: string | null, context: HistoryContext) => {
    if (!id) return
    const list = contexts.get(id) ?? []; list.push(context); contexts.set(id, list)
  }
  for (const session of agent?.sessions ?? []) for (const turn of session.turns) {
    add(turn.before, { session: session.id, turn: turn.id }); add(turn.after, { session: session.id, turn: turn.id })
    if (turn.status !== 'complete') for (const id of [turn.before, turn.after]) if (id) incomplete.add(id)
    for (const action of turn.actions) for (const id of [action.before, action.after]) {
      add(id, { session: session.id, turn: turn.id, action: action.id })
      if (id && turn.status !== 'complete') incomplete.add(id)
    }
  }
  const unknown = new Set(agent?.unknown?.map(e => e.checkpoint))
  const safety = new Set(journal?.history.map(e => e.safety))
  const branches = branchMap(records)
  const entries = records.map((record, order): TimelineEntry => {
    const parent = record.parent ? byId.get(record.parent) : undefined
    const refs = contexts.get(record.id) ?? []
    const changedFiles = parent ? compareFiles(record, parent).filter(f => ['added', 'modified', 'deleted'].includes(f.kind)).length :
      record.parent || record.unknownAfterRestore ? null : Object.keys(record.files).length
    return { id: record.id, projectId, createdAt: record.createdAt, parent: record.parent,
      parentState: record.unknownAfterRestore ? 'unknown' : record.parent ? parent ? 'known' : 'missing' : 'root', children: [], order,
      status: record.status ?? 'unknown', warnings: record.skipped ?? [], changedFiles, fileCount: Object.keys(record.files).length, contexts: refs, incomplete: incomplete.has(record.id), branchId: branches.get(record.id)?.id ?? null,
      source: safety.has(record.id) ? 'safety' : unknown.has(record.id) ? 'unknown' : refs.length ? 'agent' :
        record.source === 'manual' ? 'manual' : record.source === 'safety' ? 'safety' : 'unknown' }
  })
  const mapped = new Map(entries.map(e => [e.id, e]))
  for (const entry of entries) if (entry.parent) mapped.get(entry.parent)?.children.push(entry.id)
  entries.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.order - b.order)
  const events: HistoryEvent[] = (journal?.history ?? []).map(e => ({
    id: e.id, kind: e.kind, createdAt: e.createdAt ?? null, checkpoint: e.targetCheckpoint ?? null
  }))
  const lastEvent = journal?.history.at(-1)
  const consumed = lastEvent && records.some(r => r.branch?.afterRestore === lastEvent.id || r.unknownAfterRestore === lastEvent.id)
  const cursor = lastEvent?.targetCheckpoint && !consumed ? lastEvent.targetCheckpoint : records.at(-1)?.id ?? null
  return { entries, events, branches: branchViews(records, journal), cursor }
}
