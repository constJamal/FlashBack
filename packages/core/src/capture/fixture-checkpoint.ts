import { mkdir, realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve, join } from 'node:path'
import { captureFiles } from './checkpoint-capture'
import { EncryptedVault } from '../storage/encrypted-vault'
import { CheckpointIndex } from '../storage/checkpoint-index'

/** Test-only integration. Not safe for user projects until Windows path-race and multi-process protections exist. */
export async function createFixtureCheckpoint(project: string, store: string, key: Buffer): Promise<{ status: 'complete' | 'incomplete' }> {
  const root = await realpath(project)
  const proposed = resolve(store)
  const location = relative(root, proposed)
  if (!location || (!location.startsWith('..\\') && !location.startsWith('../') && location !== '..' && !isAbsolute(location))) throw new Error('Storage must be outside project')
  await mkdir(store, { recursive: true })
  const canonical = await realpath(store)
  const actual = relative(root, canonical)
  if (!actual || (!actual.startsWith('..\\') && !actual.startsWith('../') && actual !== '..' && !isAbsolute(actual))) throw new Error('Storage must be outside project')
  const vault = await EncryptedVault.open(join(canonical, 'blobs'), key)
  const index = await CheckpointIndex.open(join(canonical, 'index'), key)
  const captured = await captureFiles(root, async (_name, bytes) => vault.put(bytes))
  if (!captured.complete) return { status: 'incomplete' }
  await index.commit(captured.files)
  return { status: 'complete' }
}
