import { expect, it } from 'vitest'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { EncryptedVault } from '../src/storage/encrypted-vault'
import { CheckpointIndex } from '../src/storage/checkpoint-index'
import { writeRetention } from '../src/storage/retention-settings'
import { cleanupConfirmed, cleanupPreview, recoverCleanup } from '../src/storage/cleanup'

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'flashback-cleanup-')), key = randomBytes(32)
  await mkdir(join(root, 'blobs')); await mkdir(join(root, 'index'))
  const vault = await EncryptedVault.open(join(root, 'blobs'), key)
  const shared = await vault.put(Buffer.from('shared test content'))
  const original = await vault.put(Buffer.from('original test content'))
  const later = await vault.put(Buffer.from('later test content'))
  const index = await CheckpointIndex.open(join(root, 'index'), key)
  const first = await index.commit({ 'shared.txt': shared, 'original.txt': original })
  await index.setPinned(first.id, true)
  const second = await index.commit({ 'shared.txt': shared, 'later.txt': later })
  await writeRetention(root, key, 0)
  return { root, key, vault, shared, original, later, first, second }
}

it('removes only confirmed records and blobs not needed by retained checkpoints', async () => {
  const f = await setup()
  try {
    const preview = await cleanupPreview(f.root, f.key)
    expect(preview.remove.map(entry => entry.id)).toEqual([f.second.id])
    expect(await cleanupConfirmed(f.root, f.key, preview.token)).toEqual({ checkpoints: 1, blobs: 1 })
    expect((await (await CheckpointIndex.open(join(f.root, 'index'), f.key)).list()).map(entry => entry.id)).toEqual([f.first.id])
    expect((await f.vault.get(f.shared)).toString()).toBe('shared test content')
    expect((await f.vault.get(f.original)).toString()).toBe('original test content')
    await expect(f.vault.get(f.later)).rejects.toMatchObject({ code: 'ENOENT' })
  } finally { await rm(f.root, { recursive: true, force: true }) }
})

it('rejects a stale preview without changing records or blobs', async () => {
  const f = await setup()
  try {
    const preview = await cleanupPreview(f.root, f.key)
    await (await CheckpointIndex.open(join(f.root, 'index'), f.key)).setPinned(f.second.id, true)
    const before = await readFile(join(f.root, 'index', 'index.enc')), blobs = await readdir(join(f.root, 'blobs'))
    await expect(cleanupConfirmed(f.root, f.key, preview.token)).rejects.toThrow('preview')
    expect(await readFile(join(f.root, 'index', 'index.enc'))).toEqual(before)
    expect(await readdir(join(f.root, 'blobs'))).toEqual(blobs)
  } finally { await rm(f.root, { recursive: true, force: true }) }
})

it('deletes nothing if the checkpoint index or any referenced blob is unreadable', async () => {
  const f = await setup()
  try {
    const preview = await cleanupPreview(f.root, f.key), indexPath = join(f.root, 'index', 'index.enc')
    const before = await readFile(indexPath), blobs = await readdir(join(f.root, 'blobs'))
    const corrupt = Buffer.from(before); corrupt[corrupt.length - 1] ^= 1; await writeFile(indexPath, corrupt)
    await expect(cleanupConfirmed(f.root, f.key, preview.token)).rejects.toThrow()
    expect(await readFile(indexPath)).toEqual(corrupt)
    expect(await readdir(join(f.root, 'blobs'))).toEqual(blobs)
    await writeFile(indexPath, before)
    const blobPath = join(f.root, 'blobs', f.original), originalBlob = await readFile(blobPath)
    await writeFile(blobPath, Buffer.alloc(originalBlob.length))
    await expect(cleanupConfirmed(f.root, f.key, preview.token)).rejects.toThrow()
    expect(await readFile(indexPath)).toEqual(before)
    expect(await readdir(join(f.root, 'blobs'))).toEqual(blobs)
  } finally { await rm(f.root, { recursive: true, force: true }) }
})

it('abandons an interrupted cleanup before publishing the index without deleting blobs', async () => {
  const f = await setup()
  try {
    const preview = await cleanupPreview(f.root, f.key), before = await readFile(join(f.root, 'index', 'index.enc')), blobs = await readdir(join(f.root, 'blobs'))
    await expect(cleanupConfirmed(f.root, f.key, preview.token, { afterJournal: async () => { throw new Error('interrupted') } })).rejects.toThrow('interrupted')
    await recoverCleanup(f.root, f.key)
    expect(await readFile(join(f.root, 'index', 'index.enc'))).toEqual(before)
    expect(await readdir(join(f.root, 'blobs'))).toEqual(blobs)
    expect(await readdir(f.root)).not.toContain('cleanup.enc')
  } finally { await rm(f.root, { recursive: true, force: true }) }
})

it('finishes a published interrupted cleanup without harming remaining content', async () => {
  const f = await setup()
  try {
    const preview = await cleanupPreview(f.root, f.key)
    await expect(cleanupConfirmed(f.root, f.key, preview.token, { afterIndex: async () => { throw new Error('interrupted') } })).rejects.toThrow('interrupted')
    expect(await readdir(f.root)).toContain('cleanup.enc')
    await recoverCleanup(f.root, f.key)
    expect(await readdir(f.root)).not.toContain('cleanup.enc')
    expect((await f.vault.get(f.original)).toString()).toBe('original test content')
    expect((await f.vault.get(f.shared)).toString()).toBe('shared test content')
    await expect(f.vault.get(f.later)).rejects.toMatchObject({ code: 'ENOENT' })
  } finally { await rm(f.root, { recursive: true, force: true }) }
})

it('fails closed if an interrupted cleanup journal is unreadable', async () => {
  const f = await setup()
  try {
    const preview = await cleanupPreview(f.root, f.key)
    await expect(cleanupConfirmed(f.root, f.key, preview.token, { afterIndex: async () => { throw new Error('interrupted') } })).rejects.toThrow('interrupted')
    const journal = join(f.root, 'cleanup.enc'), bytes = await readFile(journal), blobs = await readdir(join(f.root, 'blobs')), index = await readFile(join(f.root, 'index', 'index.enc'))
    bytes[bytes.length - 1] ^= 1; await writeFile(journal, bytes)
    await expect(recoverCleanup(f.root, f.key)).rejects.toThrow()
    expect(await readdir(join(f.root, 'blobs'))).toEqual(blobs)
    expect(await readFile(join(f.root, 'index', 'index.enc'))).toEqual(index)
    expect(await readFile(journal)).toEqual(bytes)
  } finally { await rm(f.root, { recursive: true, force: true }) }
})
