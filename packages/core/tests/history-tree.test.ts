import { expect, it } from 'vitest'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCheckpoint } from '../src/capture/checkpoint-operation'
import { CheckpointIndex } from '../src/storage/checkpoint-index'
import { EncryptedVault } from '../src/storage/encrypted-vault'
import { historicalTree } from '../src/history/tree'

it('inspects nested, Unicode, long, binary and renamed files without changing the project', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fb-tree-')), project = join(root, 'project'), store = join(root, 'vault'), key = randomBytes(32)
  try {
    const nested = join(project, 'src', 'long-'.repeat(10), 'more-'.repeat(10), 'end-'.repeat(10))
    await mkdir(nested, { recursive: true })
    await writeFile(join(nested, 'unicode-\u00e9.bin'), Buffer.from([0, 255, 1]))
    await writeFile(join(project, 'old.txt'), 'same bytes')
    await createCheckpoint(project, store, key)
    await rename(join(project, 'old.txt'), join(project, 'new.txt'))
    await createCheckpoint(project, store, key)
    const index = await CheckpointIndex.open(join(store, 'index'), key)
    const [first, second] = await index.list()
    const before = await readFile(join(store, 'index', 'index.enc'))
    const tree = await historicalTree(store, key, second.id)
    expect(tree.files.find(f => f.path === 'old.txt')?.kind).toBe('deleted')
    expect(tree.files.find(f => f.path === 'new.txt')?.kind).toBe('added')
    expect(tree.files.find(f => f.path.endsWith('.bin'))).toMatchObject({ size: 3, kind: 'unchanged', type: 'bin' })
    expect(await readFile(join(store, 'index', 'index.enc'))).toEqual(before)
    await expect(historicalTree(store, key, '../escape')).rejects.toThrow()
    await expect(historicalTree(store, key, randomUUID())).rejects.toThrow()
    const readonly = await CheckpointIndex.open(join(store, 'index'), key, true)
    await expect(readonly.setPinned(first.id, true)).rejects.toThrow('Read-only')
    const vault = await EncryptedVault.open(join(store, 'blobs'), key, true)
    await expect(vault.put(Buffer.from('no write'))).rejects.toThrow('Read-only')
    const blob = first.files['old.txt']
    await writeFile(join(store, 'blobs', blob), Buffer.alloc(32))
    expect((await historicalTree(store, key, second.id)).files.find(f => f.path === 'old.txt')?.reason).toBe('Saved content unavailable')
  } finally { key.fill(0); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) }
})
