import { createHash } from 'node:crypto'
import { lstat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { CheckpointIndex, type Checkpoint } from './checkpoint-index'
import { EncryptedVault } from './encrypted-vault'
import { previewRetention } from './retention'
import { readRetention } from './retention-settings'
import { entriesDigest, readCleanupJournal, writeCleanupJournal } from './cleanup-journal'
import { readRestoreJournal } from '../restore/journal'

type Preview = { keep: number; token: string; remove: Array<{ id: string; createdAt: string; files: number; size: number }> }

async function plan(root: string, key: Buffer): Promise<{ preview: Preview; entries: Checkpoint[]; reachable: Set<string> }> {
  const keep = await readRetention(root, key)
  const entries = await (await CheckpointIndex.open(join(root, 'index'), key)).list()
  const result = previewRetention(entries, keep, await readRestoreJournal(root, key))
  const token = createHash('sha256').update(JSON.stringify({ keep, entries })).digest('hex')
  const removed = new Set(result.remove)
  return { entries, reachable: new Set(result.reachableBlobs), preview: { keep, token, remove: entries.filter(entry => removed.has(entry.id)).map(entry => ({ id: entry.id, createdAt: entry.createdAt, files: Object.keys(entry.files).length, size: entry.size ?? 0 })) } }
}

/** Caller serializes this with all other storage mutations. */
export async function cleanupPreview(root: string, key: Buffer): Promise<Preview> { return (await plan(root, key)).preview }

/** Rechecks the confirmed preview and validates all referenced data before removing anything. */
export async function cleanupConfirmed(root: string, key: Buffer, token: string, hooks: { afterJournal?: () => Promise<void>; afterIndex?: () => Promise<void>; afterDelete?: () => Promise<void> } = {}): Promise<{ checkpoints: number; blobs: number }> {
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('Invalid cleanup preview')
  const current = await plan(root, key)
  if (current.preview.token !== token) throw new Error('Cleanup preview changed')
  if (!current.preview.remove.length) return { checkpoints: 0, blobs: 0 }
  const ids = new Set(current.preview.remove.map(entry => entry.id))
  const vault = await EncryptedVault.open(join(root, 'blobs'), key)
  const all = new Set(current.entries.flatMap(entry => Object.values(entry.files)))
  for (const id of all) await vault.get(id)
  const garbage = new Set(current.entries.filter(entry => ids.has(entry.id)).flatMap(entry => Object.values(entry.files)).filter(id => !current.reachable.has(id)))
  const index = await CheckpointIndex.open(join(root, 'index'), key)
  const remaining = current.entries.filter(entry => !ids.has(entry.id))
  await writeCleanupJournal(root, key, { version: 1, before: entriesDigest(current.entries), after: entriesDigest(remaining), blobs: [...garbage] })
  await hooks.afterJournal?.()
  await index.removeForCleanup([...ids], current.entries)
  await hooks.afterIndex?.()
  for (const id of garbage) { await unlink(join(root, 'blobs', id)); await hooks.afterDelete?.() }
  await unlink(join(root, 'cleanup.enc'))
  return { checkpoints: ids.size, blobs: garbage.size }
}

/** Replay only an authenticated, previously confirmed cleanup; caller holds the queue. */
export async function recoverCleanup(root: string, key: Buffer): Promise<void> {
  const journal = await readCleanupJournal(root, key)
  if (!journal) return
  const indexPath = join(root, 'index', 'index.enc')
  const info = await lstat(indexPath)
  if (!info.isFile() || info.isSymbolicLink()) throw new Error('Invalid checkpoint index')
  const entries = await (await CheckpointIndex.open(join(root, 'index'), key)).list()
  const checked = previewRetention(entries, entries.length, await readRestoreJournal(root, key))
  const digest = entriesDigest(entries)
  if (digest === journal.before) { await unlink(join(root, 'cleanup.enc')); return }
  if (digest !== journal.after) throw new Error('Cleanup recovery state changed')
  const reachable = new Set(checked.reachableBlobs)
  if (journal.blobs.some(id => reachable.has(id))) throw new Error('Cleanup recovery references retained data')
  const vault = await EncryptedVault.open(join(root, 'blobs'), key)
  for (const id of reachable) await vault.get(id)
  const existing: string[] = []
  for (const id of journal.blobs) {
    const path = join(root, 'blobs', id)
    let blob
    try { blob = await lstat(path) } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error }
    if (!blob.isFile() || blob.isSymbolicLink()) throw new Error('Invalid cleanup blob')
    existing.push(path)
  }
  for (const path of existing) await unlink(path)
  await unlink(join(root, 'cleanup.enc'))
}
