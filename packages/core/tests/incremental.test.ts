import { expect, it } from 'vitest'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { createCheckpoint } from '../src/capture/checkpoint-operation'
import { captureIncremental } from '../src/capture/incremental'
import { CheckpointIndex } from '../src/storage/checkpoint-index'
import { EncryptedVault } from '../src/storage/encrypted-vault'
import { previewRetention } from '../src/storage/retention'

it('captures only candidates, verifies changed bytes and preserves unchanged versions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-delta-')), project = join(root, 'project'), store = join(root, 'store'), key = randomBytes(32)
  try {
    await mkdir(project)
    for (const name of ['a', 'b', 'deleted']) await writeFile(join(project, name), name)
    await createCheckpoint(project, store, key)
    const index = () => CheckpointIndex.open(join(store, 'index'), key).then(i => i.list())
    const first = (await index())[0]
    await writeFile(join(project, 'a'), 'new'); await writeFile(join(project, 'created'), Buffer.from([0, 255])); await rm(join(project, 'deleted'))
    const delta = await captureIncremental(project, store, key, ['a', 'created', 'deleted'], 'turn-1')
    expect(delta.changed.sort()).toEqual(['a', 'created', 'deleted'])
    expect(delta.reads).toBe(2); expect(delta.reconcileRequired).toBe(false)
    const second = (await index()).at(-1)!
    expect(second.files.b).toBe(first.files.b); expect(second.files.deleted).toBeUndefined()
    expect(second.groupId).toBe('turn-1')
    const vault = await EncryptedVault.open(join(store, 'blobs'), key)
    expect((await vault.get(second.files.a)).toString()).toBe('new')
    expect(await vault.get(second.files.created)).toEqual(Buffer.from([0, 255]))
    await expect(captureIncremental(project, store, key, ['../outside'])).rejects.toThrow()
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('counts turn groups together and keeps pinned groups and ancestors', () => {
  const record = (id: string, groupId: string, pinned = false) => ({ version: 1 as const, id, groupId, parent: null, pinned, createdAt: new Date().toISOString(), files: {}, deleted: [] })
  const entries = [record('a', 'one'), record('b', 'one'), record('c', 'two'), record('d', 'two'), record('e', 'pin', true), record('f', 'pin')]
  expect(previewRetention(entries, 1).remove).toEqual(['a', 'b'])
})
