import { mkdir, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { EncryptedVault } from '../storage/encrypted-vault'
import { CheckpointIndex } from '../storage/checkpoint-index'
import { captureFiles } from './checkpoint-capture'
import { readStoragePolicy } from '../storage/storage-policy'

export async function createCheckpoint(project: string, store: string, key: Buffer, hooks: { afterBlob?: () => Promise<void>; afterVerify?: () => Promise<void>; beforePublish?: () => Promise<void> } = {}, source?: 'manual' | 'safety'): Promise<{ status: 'complete' | 'complete-with-warnings'; skipped: Array<{ path: string; reason: string }> }> {
  const root = await realpath(project)
  function assertOutside(candidate: string) {
    const rel = relative(root, candidate)
    if (!rel || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('../') && !rel.startsWith('..\\'))) throw new Error('Storage must be outside project')
  }
  assertOutside(resolve(store))
  await mkdir(store, { recursive: true })
  const canonical = await realpath(store)
  assertOutside(canonical)
  const vault = await EncryptedVault.open(join(canonical, 'blobs'), key)
  const index = await CheckpointIndex.open(join(canonical, 'index'), key)
  const policy = await readStoragePolicy(canonical, key)
  let size = 0
  const captured = await captureFiles(root, async (_name, bytes) => {
    const id = await vault.put(bytes)
    await hooks.afterBlob?.()
    if (!(await vault.get(id)).equals(bytes)) throw new Error('Saved content verification failed')
    await hooks.afterVerify?.()
    size += bytes.length
    return id
  }, { policy })
  const status = captured.skipped.length ? 'complete-with-warnings' as const : 'complete' as const
  await index.commit(captured.files, { status, skipped: captured.skipped, size, policy, ...(source ? { source } : {}) }, hooks.beforePublish)
  return { status, skipped: captured.skipped }
}
