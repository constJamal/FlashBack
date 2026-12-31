import { randomUUID } from 'node:crypto'
import { readFile, realpath, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { CheckpointIndex } from '../storage/checkpoint-index'
import { EncryptedVault } from '../storage/encrypted-vault'
import { applyFile, currentHash } from './file-writes'
import { checkedPath } from './paths'
import { hashBytes, type RestoreOperation, type RestoreResult } from './preview'
import { readRestoreJournal, writeRestoreJournal, type JournalOperation, type RestoreJournal, type Transaction } from './journal'
import { readStoragePolicy } from '../storage/storage-policy'
import { assertPathAllowed, policiesSince } from './storage-guard'

export type Boundary = (point: string, path?: string) => Promise<void>
function operation(path: string, expected: string | null, target: string | null): RestoreOperation {
  return { path, expected, target, action: target === null ? 'delete' : expected === null ? 'create' : 'overwrite' }
}
async function verifyTransaction(store: string, key: Buffer, tx: Transaction) {
  const entries = await (await CheckpointIndex.open(join(store, 'index'), key)).list()
  const safety = entries.find(e => e.id === tx.safety)
  if (!safety?.pinned) throw new Error('Safety checkpoint unavailable')
  const vault = await EncryptedVault.open(join(store, 'blobs'), key)
  for (const op of tx.operations) {
    if ((Object.hasOwn(safety.files, op.path) ? safety.files[op.path] : null) !== op.before) throw new Error('Invalid safety checkpoint')
    if (op.before && hashBytes(await vault.get(op.before)) !== op.beforeHash) throw new Error('Invalid safety content')
    if (op.after && hashBytes(await vault.get(op.after)) !== op.afterHash) throw new Error('Invalid restore content')
  }
  return vault
}

async function restoreGuard(store: string, key: Buffer, safety: string) {
  const entries = await (await CheckpointIndex.open(join(store, 'index'), key)).list()
  const historical = policiesSince(entries, safety)
  return async (project: string, path: string, size?: number) =>
    assertPathAllowed(project, path, [await readStoragePolicy(store, key), ...historical], size)
}

/** Caller holds the storage queue and has already verified the preview and safety checkpoint. */
export async function transact(project: string, store: string, key: Buffer, safety: string,
  changes: RestoreOperation[], originals: Record<string, string | null>, kind: Transaction['kind'] = 'restore', boundary?: Boundary, targetCheckpoint?: string): Promise<RestoreResult> {
  project = await realpath(project)
  const journal: RestoreJournal = await readRestoreJournal(store, key) ?? { version: 1, project, pending: null, history: [] }
  if (journal.project !== project || journal.pending) throw new Error('Restore recovery is required')
  const vault = await EncryptedVault.open(join(store, 'blobs'), key)
  const guard = await restoreGuard(store, key, safety)
  const operations: JournalOperation[] = []
  for (const op of changes) {
    if (op.action === 'unchanged') continue
    await guard(project, op.path, op.target ? (await vault.get(op.target)).length : undefined)
    if (await currentHash(project, op.path) !== op.expected) throw new Error('Files changed. Create a new preview.')
    operations.push({ path: op.path, before: originals[op.path] ?? null, beforeHash: op.expected,
      after: op.target, afterHash: op.target ? hashBytes(await vault.get(op.target)) : null })
  }
  const tx: Transaction = { id: randomUUID(), createdAt: new Date().toISOString(), kind, safety, operations, completed: [], temporary: null, ...(targetCheckpoint ? { targetCheckpoint } : {}) }
  await verifyTransaction(store, key, tx)
  journal.pending = tx
  await writeRestoreJournal(store, key, journal)
  const completed: string[] = []
  let currentPath: string | undefined
  try {
    await boundary?.('afterJournal')
    for (const op of tx.operations) {
      currentPath = op.path
      const content = op.after ? await vault.get(op.after) : null
      await applyFile(project, operation(op.path, op.beforeHash, op.after), content, { authorize: () => guard(project, op.path, content?.length), boundary: async (point, path, temporary) => {
        if (point === 'beforeTemporary') { tx.temporary = temporary!; await writeRestoreJournal(store, key, journal) }
        await boundary?.(point, path)
      } })
      tx.temporary = null
      tx.completed.push(op.path); completed.push(op.path)
      await writeRestoreJournal(store, key, journal)
      await boundary?.('afterCompleted', op.path)
    }
    await boundary?.('beforeComplete')
    journal.pending = null
    journal.history.push(structuredClone(tx))
    await writeRestoreJournal(store, key, journal)
    return { state: 'completed', completed, conflicts: [] }
  } catch {
    return { state: 'recovery-required', completed, conflicts: currentPath ? [currentPath] : [] }
  }
}

/** Roll back only files still matching the recorded restore output. Recovery is restartable. */
export async function recoverRestore(project: string, store: string, key: Buffer, boundary?: Boundary): Promise<RestoreResult> {
  const journal = await readRestoreJournal(store, key)
  if (!journal?.pending) return { state: 'completed', completed: [], conflicts: [] }
  if (journal.project !== await realpath(project)) throw new Error('Project does not match restore journal')
  const tx = journal.pending, vault = await verifyTransaction(store, key, tx)
  const guard = await restoreGuard(store, key, tx.safety)
  const completed: string[] = [], conflicts: string[] = []
  if (tx.temporary) {
    const name = tx.temporary
    try {
      await guard(project, name)
      const hash = await currentHash(project, name)
      if (hash !== null) {
        const path = await checkedPath(project, name), bytes = await readFile(path)
        let recognized = false
        for (const op of tx.operations) for (const blob of [op.before, op.after]) {
          if (blob && (await vault.get(blob)).subarray(0, bytes.length).equals(bytes)) recognized = true
        }
        if (!recognized) throw new Error('Unrecognized temporary file')
        await unlink(path)
      }
      tx.temporary = null
      await writeRestoreJournal(store, key, journal)
    } catch { return { state: 'recovery-required', completed, conflicts: [name] } }
  }
  for (const op of [...tx.operations].reverse()) {
    try {
      const current = await currentHash(project, op.path)
      if (current === op.beforeHash) continue
      if (current !== op.afterHash) { conflicts.push(op.path); continue }
      const content = op.before ? await vault.get(op.before) : null
      await applyFile(project, operation(op.path, current, op.before), content, { authorize: () => guard(project, op.path, content?.length), boundary: async (point, path, temporary) => {
        if (point === 'beforeTemporary') { tx.temporary = temporary!; await writeRestoreJournal(store, key, journal) }
        await boundary?.('recovery-' + point, path)
      } })
      tx.temporary = null
      completed.push(op.path)
      await writeRestoreJournal(store, key, journal)
      await boundary?.('recovery-afterCompleted', op.path)
    } catch { conflicts.push(op.path) }
  }
  if (conflicts.length) return { state: 'recovery-required', completed, conflicts }
  journal.pending = null
  await writeRestoreJournal(store, key, journal)
  return { state: 'completed', completed, conflicts }
}



