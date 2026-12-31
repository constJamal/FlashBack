import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { captureFiles } from '../capture/checkpoint-capture'
import { CheckpointIndex, type Checkpoint } from '../storage/checkpoint-index'
import { EncryptedVault } from '../storage/encrypted-vault'
import { previewRetention } from '../storage/retention'
import { validRestorePath } from './paths'
import { lstat } from 'node:fs/promises'
import { defaultPolicy, readStoragePolicy, type StoragePolicy } from '../storage/storage-policy'
import { assertPathAllowed, policiesSince } from './storage-guard'

export type RestoreSelection = { kind: 'file'; checkpoint: string; path: string } |
  { kind: 'checkpoint'; checkpoint: string } | { kind: 'time'; at: string } |
  { kind: 'turn'; id: string } | { kind: 'session'; id: string }
export type RestoreOperation = { path: string; action: 'create' | 'overwrite' | 'delete' | 'unchanged'; expected: string | null; target: string | null }
export type RestorePreview = { id: string; checkpoint: string; operations: RestoreOperation[]; warnings: Array<{ path: string; reason: string }>; fingerprint: string }
export type RestoreResult = { state: 'completed' | 'blocked' | 'recovery-required'; completed: string[]; conflicts: string[] }
export const hashBytes = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

export function selectCheckpoint(entries: Checkpoint[], selection: RestoreSelection): Checkpoint {
  if (selection.kind === 'turn' || selection.kind === 'session') throw new Error('Turn and session history is unavailable')
  if (selection.kind === 'time') {
    const time = Date.parse(selection.at)
    if (!Number.isFinite(time)) throw new Error('Invalid time')
    const selected = entries.filter(entry => Date.parse(entry.createdAt) <= time).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)).at(-1)
    if (!selected) throw new Error('No checkpoint at or before that time')
    return selected
  }
  const selected = entries.find(entry => entry.id === selection.checkpoint)
  if (!selected) throw new Error('Checkpoint not found')
  return selected
}

/** Read-only. Blob identifiers are authenticated by the vault when opened. */
export async function previewRestore(project: string, store: string, key: Buffer, selection: RestoreSelection): Promise<RestorePreview> {
  for (const path of [join(store, 'index', 'index.enc'), join(store, 'blobs')]) {
    const info = await lstat(path)
    if (info.isSymbolicLink()) throw new Error('Invalid vault path')
  }
  const entries = await (await CheckpointIndex.open(join(store, 'index'), key)).list()
  previewRetention(entries, entries.length)
  const target = selectCheckpoint(entries, selection)
  if (selection.kind === 'file' && !validRestorePath(selection.path)) throw new Error('Unsupported path')
  const vault = await EncryptedVault.open(join(store, 'blobs'), key)
  const policy = await readStoragePolicy(store, key)
  const policies = [policy, ...policiesSince(entries, target.id)]
  const current = await captureRestoreState(project, policy)
  const warnings = [...current.skipped, ...(target.skipped ?? [])]
  const operations: RestoreOperation[] = []
  const selectedPath = selection.kind === 'file' ? selection.path : undefined
  const names = new Set(Object.keys(target.files).filter(name => !selectedPath || name === selectedPath))
  // Absence alone never authorizes deletion. Require a later descendant's
  // authenticated version to match the current bytes.
  const descendants = new Set([target.id])
  const newer: Checkpoint[] = []
  for (const entry of entries) if (entry.parent && descendants.has(entry.parent)) { descendants.add(entry.id); newer.push(entry) }
  for (const path of Object.keys(current.files)) {
    if (selectedPath && path !== selectedPath) continue
    if (!Object.hasOwn(target.files, path)) names.add(path)
  }
  // A matching missing target may have been renamed. Keep the new name.
  const possibleRenames = new Set<string>()
  for (const [name, blob] of Object.entries(target.files)) {
    if (validRestorePath(name) && !Object.hasOwn(current.files, name)) possibleRenames.add(hashBytes(await vault.get(blob)))
  }
  const caseNames = new Map<string, string>()
  for (const name of [...Object.keys(current.files), ...Object.keys(target.files)]) {
    const folded = name.toLowerCase(), prior = caseNames.get(folded)
    if (prior && prior !== name) { warnings.push({ path: name, reason: 'Case-only name conflict' }); continue }
    caseNames.set(folded, name)
  }
  for (const path of names) {
    if (!validRestorePath(path)) { warnings.push({ path, reason: 'Unsupported path' }); continue }
    if (current.skipped.some(item => item.path === '.' || path === item.path || path.startsWith(item.path + '/'))) {
      warnings.push({ path, reason: 'Current file could not be read safely; kept' }); continue
    }
    try { await assertPathAllowed(project, path, policies) }
    catch { warnings.push({ path, reason: 'Excluded or unsupported path; kept' }); continue }
    if ([...names].some(other => other !== path && other.toLowerCase() === path.toLowerCase()) ||
        (caseNames.get(path.toLowerCase()) !== undefined && caseNames.get(path.toLowerCase()) !== path)) {
      warnings.push({ path, reason: 'Case-only name conflict' }); continue
    }
    const expected = current.files[path] ?? null
    const blob = Object.hasOwn(target.files, path) ? target.files[path] : undefined
    if (blob) {
      const content = await vault.get(blob)
      try { await assertPathAllowed(project, path, policies, content.length) }
      catch { warnings.push({ path, reason: 'Excluded content; kept' }); continue }
      const hash = hashBytes(content)
      operations.push({ path, expected, target: blob, action: expected === hash ? 'unchanged' : expected === null ? 'create' : 'overwrite' })
    } else if (expected && possibleRenames.has(expected)) {
      warnings.push({ path, reason: 'Possible renamed file; kept' })
    } else if (expected && possibleRenames.size > 0) {
      warnings.push({ path, reason: 'A target file is missing; this may be a renamed file. Kept.' })
    } else if (expected && Boolean(target.status) && !target.skipped?.some(item => item.path === '.' || path === item.path || path.startsWith(item.path + '/'))) {
      let proven = false
      for (const later of newer) {
        const id = Object.hasOwn(later.files, path) ? later.files[path] : undefined
        if (id && hashBytes(await vault.get(id)) === expected) { proven = true; break }
      }
      if (proven) operations.push({ path, expected, target: null, action: 'delete' })
      else warnings.push({ path, reason: 'No later checkpoint proves this file is newer; kept' })
    } else if (expected) warnings.push({ path, reason: 'Incomplete history; kept' })
  }
  const fingerprint = current.fingerprint
  operations.sort((a, b) => a.path.localeCompare(b.path)); warnings.sort((a, b) => a.path.localeCompare(b.path) || a.reason.localeCompare(b.reason))
  return { id: randomUUID(), checkpoint: target.id, operations, warnings, fingerprint }
}

export function assertFreshPreview(original: RestorePreview, current: RestorePreview): void {
  if (original.checkpoint !== current.checkpoint || original.fingerprint !== current.fingerprint ||
    JSON.stringify(original.operations) !== JSON.stringify(current.operations) ||
    JSON.stringify(original.warnings) !== JSON.stringify(current.warnings)) throw new Error('Files changed. Create a new preview.')
}



export async function captureRestoreState(project: string, policy: StoragePolicy = defaultPolicy()) {
  const captured = await captureFiles(project, async (_name, bytes) => hashBytes(bytes), { policy })
  const fingerprint = hashBytes(Buffer.from(JSON.stringify({
    policy,
    files: Object.entries(captured.files).sort(),
    skipped: captured.skipped.slice().sort((a, b) => a.path.localeCompare(b.path) || a.reason.localeCompare(b.reason))
  })))
  return { ...captured, fingerprint }
}


