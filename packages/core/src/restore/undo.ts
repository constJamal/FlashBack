import { realpath } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { currentHash } from './file-writes'
import { readRestoreJournal } from './journal'
import { protectOperations } from './prepare'
import { captureRestoreState, hashBytes, type RestoreOperation } from './preview'
import { transact, type Boundary } from './transaction'
import { readStoragePolicy } from '../storage/storage-policy'
import { CheckpointIndex } from '../storage/checkpoint-index'
import { EncryptedVault } from '../storage/encrypted-vault'
import { join } from 'node:path'
import { assertPathAllowed, policiesSince } from './storage-guard'

export type UndoPreview = { id: string; transaction: string; kind: 'undo' | 'redo'; operations: RestoreOperation[]; conflicts: string[]; fingerprint: string; targetCheckpoint: string }

/** Undo always covers the whole most recent transaction. Redo reverses an undo. */
export async function previewUndo(project: string, store: string, key: Buffer): Promise<UndoPreview> {
  const journal = await readRestoreJournal(store, key)
  if (journal && journal.project !== await realpath(project)) throw new Error('Project does not match restore history')
  if (!journal || journal.pending) throw new Error('No undo is available while recovery is pending')
  const tx = journal.history.at(-1)
  if (!tx) throw new Error('No restore to undo')
  const policy = await readStoragePolicy(store, key)
  const entries = await (await CheckpointIndex.open(join(store, 'index'), key)).list()
  const policies = [policy, ...policiesSince(entries, tx.safety)]
  const vault = await EncryptedVault.open(join(store, 'blobs'), key)
  const operations: RestoreOperation[] = [], conflicts: string[] = []
  for (const op of tx.operations) {
    try {
      await assertPathAllowed(project, op.path, policies, op.before ? (await vault.get(op.before)).length : undefined)
      if (await currentHash(project, op.path) !== op.afterHash) { conflicts.push(op.path); continue }
      operations.push({ path: op.path, expected: op.afterHash, target: op.before,
        action: op.before === null ? 'delete' : op.afterHash === null ? 'create' : 'overwrite' })
    } catch { conflicts.push(op.path) }
  }
  const kind = tx.kind === 'undo' ? 'redo' : 'undo'
  const projectFingerprint = (await captureRestoreState(project, policy)).fingerprint
  const fingerprint = hashBytes(Buffer.from(JSON.stringify({ transaction: tx.id, kind, operations, conflicts, projectFingerprint })))
  return { id: randomUUID(), transaction: tx.id, kind, operations, conflicts, fingerprint, targetCheckpoint: tx.safety }
}
export async function applyUndo(project: string, store: string, key: Buffer, preview: UndoPreview, confirmed: boolean, boundary?: Boundary) {
  if (confirmed !== true) throw new Error('Confirmation required')
  const fresh = await previewUndo(project, store, key)
  if (fresh.fingerprint !== preview.fingerprint || fresh.conflicts.length) throw new Error('Files changed. Undo is blocked; create a new preview.')
  const prepared = await protectOperations(project, store, key, fresh.operations)
  if ((await previewUndo(project, store, key)).fingerprint !== fresh.fingerprint) throw new Error('Files changed. Create a new preview.')
  return transact(project, store, key, prepared.safety, prepared.changes, prepared.originals, fresh.kind, boundary, fresh.targetCheckpoint)
}




