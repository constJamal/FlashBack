import { join } from 'node:path'
import { createCheckpoint } from '../capture/checkpoint-operation'
import { CheckpointIndex } from '../storage/checkpoint-index'
import { EncryptedVault } from '../storage/encrypted-vault'
import { assertFreshPreview, captureRestoreState, hashBytes, previewRestore, type RestoreOperation, type RestorePreview, type RestoreSelection } from './preview'
import { currentHash } from './file-writes'
import { readStoragePolicy } from '../storage/storage-policy'

/** Caller holds the shared storage queue. No project writes happen here. */
export async function protectOperations(project: string, store: string, key: Buffer, operations: RestoreOperation[]) {
  const changes = operations.filter(op => op.action !== 'unchanged')
  const index = await CheckpointIndex.open(join(store, 'index'), key)
  const prior = (await index.list()).map(item => item.id)
  await createCheckpoint(project, store, key, {}, 'safety')
  const refreshed = await CheckpointIndex.open(join(store, 'index'), key)
  const safety = (await refreshed.list()).find(item => !prior.includes(item.id))
  if (!safety) throw new Error('Safety checkpoint was not saved')
  const vault = await EncryptedVault.open(join(store, 'blobs'), key)
  for (const op of changes) {
    const original = Object.hasOwn(safety.files, op.path) ? safety.files[op.path] : undefined
    if (op.expected === null) {
      if (original || await currentHash(project, op.path) !== null) throw new Error('File changed')
    } else if (!original || hashBytes(await vault.get(original)) !== op.expected) {
      throw new Error('Safety checkpoint does not cover every changed file')
    }
    if (op.target) await vault.get(op.target)
  }
  await refreshed.setPinned(safety.id, true)
  return { safety: safety.id, originals: Object.fromEntries(changes.map(op => [op.path, Object.hasOwn(safety.files, op.path) ? safety.files[op.path] : null])), changes }
}
export async function prepareRestore(project: string, store: string, key: Buffer, selection: RestoreSelection, preview: RestorePreview) {
  assertFreshPreview(preview, await previewRestore(project, store, key, selection))
  const prepared = await protectOperations(project, store, key, preview.operations)
  if ((await captureRestoreState(project, await readStoragePolicy(store, key))).fingerprint !== preview.fingerprint) throw new Error('Files changed. Create a new preview.')
  return prepared
}


