import { it, expect } from 'vitest'
import { randomBytes } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCheckpoint } from '../src/capture/checkpoint-operation'
import { CheckpointIndex } from '../src/storage/checkpoint-index'
import { defaultPolicy, writeStoragePolicy } from '../src/storage/storage-policy'
import { previewRestore } from '../src/restore/preview'
import { confirmRestore } from '../src/restore/restore'
import { previewUndo, applyUndo } from '../src/restore/undo'
import { recoverRestore } from '../src/restore/transaction'

async function fixture(run: (project: string, store: string, key: Buffer) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'fb-guard-')), project = join(root, 'project'), store = join(root, 'vault'), key = randomBytes(32)
  try { await mkdir(project); await mkdir(store); await run(project, store, key) }
  finally { key.fill(0); await rm(root, { recursive: true, force: true }) }
}
async function latest(store: string, key: Buffer) {
  return (await (await CheckpointIndex.open(join(store, 'index'), key)).list()).at(-1)!.id
}
const exclude = (name: string) => ({ ...defaultPolicy(), exclusions: [name] })

it('keeps files excluded now or since the target even after rules change', async () => fixture(async (project, store, key) => {
  const file = join(project, 'secret.txt')
  await writeFile(file, 'old'); await createCheckpoint(project, store, key)
  const selection = { kind: 'checkpoint' as const, checkpoint: await latest(store, key) }
  await writeFile(file, 'new')
  await writeStoragePolicy(store, key, exclude('secret.txt'))
  let preview = await previewRestore(project, store, key, selection)
  expect(preview.operations).toHaveLength(0)
  await createCheckpoint(project, store, key)
  await writeStoragePolicy(store, key, defaultPolicy())
  preview = await previewRestore(project, store, key, selection)
  expect(preview.operations).toHaveLength(0)
  expect(preview.warnings.some(w => w.path === 'secret.txt')).toBe(true)
  expect(await readFile(file, 'utf8')).toBe('new')
}))

it('blocks undo and stale previews after exclusions change', async () => fixture(async (project, store, key) => {
  const file = join(project, 'a.txt')
  await writeFile(file, 'old'); await createCheckpoint(project, store, key)
  const selection = { kind: 'checkpoint' as const, checkpoint: await latest(store, key) }
  await writeFile(file, 'new')
  const preview = await previewRestore(project, store, key, selection)
  await writeStoragePolicy(store, key, exclude('a.txt'))
  await expect(confirmRestore(project, store, key, selection, preview, true)).rejects.toThrow()
  await writeStoragePolicy(store, key, defaultPolicy())
  const fresh = await previewRestore(project, store, key, selection)
  expect((await confirmRestore(project, store, key, selection, fresh, true)).state).toBe('completed')
  const undo = await previewUndo(project, store, key)
  await writeStoragePolicy(store, key, exclude('a.txt'))
  expect((await previewUndo(project, store, key)).conflicts).toContain('a.txt')
  await expect(applyUndo(project, store, key, undo, true)).rejects.toThrow()
  expect(await readFile(file, 'utf8')).toBe('old')
}))

it('keeps a newly excluded file during interrupted restore recovery', async () => fixture(async (project, store, key) => {
  const file = join(project, 'a.txt')
  await writeFile(file, 'old'); await createCheckpoint(project, store, key)
  const selection = { kind: 'checkpoint' as const, checkpoint: await latest(store, key) }
  await writeFile(file, 'new')
  const preview = await previewRestore(project, store, key, selection)
  const result = await confirmRestore(project, store, key, selection, preview, true, async point => {
    if (point === 'afterWrite') throw new Error('interrupted')
  })
  expect(result.state).toBe('recovery-required')
  await writeStoragePolicy(store, key, exclude('a.txt'))
  expect((await recoverRestore(project, store, key)).conflicts).toContain('a.txt')
  expect(await readFile(file, 'utf8')).toBe('old')
}))
