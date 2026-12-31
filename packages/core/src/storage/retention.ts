import type { Checkpoint } from './checkpoint-index'
import { branchReferences } from '../history/branches'
import type { RestoreJournal } from '../restore/journal'

/** Preview only: callers must authenticate records and confirm before deletion. */
export function previewRetention(entries: Checkpoint[], keep: number, journal?: RestoreJournal | null): { remove: string[]; reachableBlobs: string[] } {
  if (!Number.isSafeInteger(keep) || keep < 0) throw new Error('Invalid retention limit')
  const records = new Map<string, Checkpoint>()
  for (const entry of entries) {
    const validPath = (path: unknown) => typeof path === 'string' && path.length > 0 && path.length <= 4096 && !/[\\:\x00-\x1f]/.test(path) && path.split('/').every(part => part && part !== '.' && part !== '..' && !['__proto__', 'constructor', 'prototype'].includes(part) && !/[. ]$/.test(part))
    if (!entry || (entry.groupId !== undefined && (typeof entry.groupId !== 'string' || !/^[a-zA-Z0-9_.:-]{1,128}$/.test(entry.groupId))) || entry.version !== 1 || typeof entry.id !== 'string' || !entry.id || entry.id.length > 128 || records.has(entry.id) || (entry.parent !== null && (typeof entry.parent !== 'string' || !entry.parent)) || typeof entry.createdAt !== 'string' || !Number.isFinite(Date.parse(entry.createdAt)) || typeof entry.pinned !== 'boolean' || !Array.isArray(entry.deleted) || entry.deleted.some(path => !validPath(path)) || !entry.files || typeof entry.files !== 'object' || Array.isArray(entry.files) || Object.entries(entry.files).some(([path, id]) => !validPath(path) || typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) || (entry.status !== undefined && !['complete', 'complete-with-warnings'].includes(entry.status)) || (entry.size !== undefined && (!Number.isSafeInteger(entry.size) || entry.size < 0)) || (entry.skipped !== undefined && (!Array.isArray(entry.skipped) || entry.skipped.some(item => !item || typeof item.path !== 'string' || typeof item.reason !== 'string')))) throw new Error('Invalid checkpoint record')
    records.set(entry.id, entry)
  }
  for (const entry of entries) if (entry.parent !== null && !records.has(entry.parent)) throw new Error('Missing parent checkpoint')
  const visiting = new Set<string>()
  const visited = new Set<string>()
  function visit(id: string) {
    if (visiting.has(id)) throw new Error('Invalid checkpoint ancestry')
    if (visited.has(id)) return
    visiting.add(id)
    const parent = records.get(id)!.parent
    if (parent !== null) visit(parent)
    visiting.delete(id); visited.add(id)
  }
  // Validate the whole graph, including records that might otherwise be removed.
  for (const id of records.keys()) visit(id)
  const retained = new Set<string>()
  for (const id of branchReferences(entries, journal)) {
    if (!records.has(id)) throw new Error('Required history checkpoint missing')
    retained.add(id)
  }
  const groups = new Map<string, Checkpoint[]>()
  for (const entry of entries) {
    const group = entry.groupId ? 'group:' + entry.groupId : 'checkpoint:' + entry.id
    if (!groups.has(group)) groups.set(group, [])
    groups.get(group)!.push(entry)
  }
  const pinnedGroups = [...groups.values()].filter(group => group.some(entry => entry.pinned))
  for (const group of pinnedGroups) for (const entry of group) retained.add(entry.id)
  const unpinnedGroups = [...groups.values()].filter(group => !group.some(entry => entry.pinned))
  if (keep > 0) for (const group of unpinnedGroups.slice(-keep)) for (const entry of group) retained.add(entry.id)
  const pending = [...retained]
  while (pending.length) { const parent = records.get(pending.pop()!)!.parent; if (parent !== null && !retained.has(parent)) { retained.add(parent); pending.push(parent) } }
  const blobs = new Set<string>()
  for (const id of retained) for (const blob of Object.values(records.get(id)!.files)) blobs.add(blob)
  return { remove: entries.filter(entry => !retained.has(entry.id)).map(entry => entry.id), reachableBlobs: [...blobs] }
}


