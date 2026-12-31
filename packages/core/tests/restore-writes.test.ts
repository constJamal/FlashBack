import { expect, it } from 'vitest'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { createCheckpoint } from '../src/capture/checkpoint-operation'
import { CheckpointIndex } from '../src/storage/checkpoint-index'
import { EncryptedVault } from '../src/storage/encrypted-vault'
import { previewRestore } from '../src/restore/preview'
import { prepareRestore } from '../src/restore/prepare'
import { applyFile, currentHash } from '../src/restore/file-writes'

it('backs up and verifies before safely restoring binary, empty, Unicode and deleted files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-write-')), project = join(root, 'project'), store = join(root, 'store'), key = randomBytes(32)
  try {
    await mkdir(project)
    await writeFile(join(project, 'é.bin'), Buffer.from([0, 255, 128]))
    await writeFile(join(project, 'empty'), '')
    await writeFile(join(project, 'removed'), 'original')
    await createCheckpoint(project, store, key)
    const first = (await (await CheckpointIndex.open(join(store, 'index'), key)).list())[0]
    await writeFile(join(project, 'é.bin'), 'changed'); await rm(join(project, 'removed'))
    await writeFile(join(project, 'new'), 'new'); await createCheckpoint(project, store, key)
    const selection = { kind: 'checkpoint' as const, checkpoint: first.id }
    const preview = await previewRestore(project, store, key, selection)
    const prepared = await prepareRestore(project, store, key, selection, preview)
    const entries = await (await CheckpointIndex.open(join(store, 'index'), key)).list()
    expect(entries.find(e => e.id === prepared.safety)?.pinned).toBe(true)
    const vault = await EncryptedVault.open(join(store, 'blobs'), key)
    for (const op of prepared.changes) await applyFile(project, op, op.target ? await vault.get(op.target) : null)
    expect(await readFile(join(project, 'é.bin'))).toEqual(Buffer.from([0, 255, 128]))
    expect(await readFile(join(project, 'empty'))).toHaveLength(0)
    expect(await readFile(join(project, 'removed'), 'utf8')).toBe('original')
    expect(await readFile(join(project, 'new'), 'utf8')).toBe('new')
    const secondPreview = await previewRestore(project, store, key, selection)
    const second = await prepareRestore(project, store, key, selection, secondPreview)
    for (const op of second.changes) await applyFile(project, op, op.target ? await vault.get(op.target) : null)
    expect(await currentHash(project, 'new')).toBeNull()
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('rejects stale previews and leaves the original intact on a failed temporary write', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-write-fail-')), project = join(root, 'project'), store = join(root, 'store'), key = randomBytes(32)
  try {
    await mkdir(project); await writeFile(join(project, 'a'), 'old'); await createCheckpoint(project, store, key)
    const first = (await (await CheckpointIndex.open(join(store, 'index'), key)).list())[0]
    await writeFile(join(project, 'a'), 'current')
    const selection = { kind: 'file' as const, checkpoint: first.id, path: 'a' }
    const preview = await previewRestore(project, store, key, selection)
    await writeFile(join(project, 'a'), 'edited')
    await expect(prepareRestore(project, store, key, selection, preview)).rejects.toThrow('new preview')
    await writeFile(join(project, 'a'), 'current')
    const op = preview.operations[0]
    await expect(applyFile(project, op, Buffer.from('old'), { boundary: async point => { if (point === 'afterTemporary') throw new Error('ENOSPC') } })).rejects.toThrow('ENOSPC')
    expect(await readFile(join(project, 'a'), 'utf8')).toBe('current')
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('restores a long Windows path through a sibling temporary file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-long-')), project = join(root, 'project'), key = randomBytes(32)
  const name = Array.from({ length: 8 }, (_, i) => 'folder-' + i + '-'.repeat(24)).join('/') + '/file.txt'
  try {
    await mkdir(join(project, ...name.split('/').slice(0, -1)), { recursive: true })
    await writeFile(join(project, ...name.split('/')), 'old')
    const store = join(root, 'store')
    await createCheckpoint(project, store, key)
    const first = (await (await CheckpointIndex.open(join(store, 'index'), key)).list())[0]
    await rm(join(project, ...name.split('/')))
    const selection = { kind: 'file' as const, checkpoint: first.id, path: name }
    const preview = await previewRestore(project, store, key, selection)
    const prepared = await prepareRestore(project, store, key, selection, preview)
    const vault = await EncryptedVault.open(join(store, 'blobs'), key)
    await applyFile(project, prepared.changes[0], await vault.get(prepared.changes[0].target!))
    expect(await readFile(join(project, ...name.split('/')), 'utf8')).toBe('old')
  } finally { await rm(root, { recursive: true, force: true }) }
})

it.each(['ENOSPC', 'EACCES', 'EBUSY'])('reports partial failure on %s without losing original content', async code => {
  const { transact, recoverRestore } = await import('../src/restore/transaction')
  const root = await mkdtemp(join(tmpdir(), 'flashback-write-error-')), project = join(root, 'project'), store = join(root, 'store'), key = randomBytes(32)
  try {
    await mkdir(project)
    for (const file of ['a', 'b']) await writeFile(join(project, file), 'old')
    await createCheckpoint(project, store, key)
    const first = (await (await CheckpointIndex.open(join(store, 'index'), key)).list())[0]
    for (const file of ['a', 'b']) await writeFile(join(project, file), 'current')
    const selection = { kind: 'checkpoint' as const, checkpoint: first.id }
    const preview = await previewRestore(project, store, key, selection)
    const prepared = await prepareRestore(project, store, key, selection, preview)
    const result = await transact(project, store, key, prepared.safety, prepared.changes, prepared.originals, 'restore', async (point, path) => {
      if (point === 'afterTemporary' && path === 'b') throw Object.assign(new Error(code), { code })
    })
    expect(result).toEqual({ state: 'recovery-required', completed: ['a'], conflicts: ['b'] })
    expect((await recoverRestore(project, store, key)).state).toBe('completed')
    expect(await readFile(join(project, 'a'), 'utf8')).toBe('current')
    expect(await readFile(join(project, 'b'), 'utf8')).toBe('current')
    const entries = await (await CheckpointIndex.open(join(store, 'index'), key)).list()
    const vault = await EncryptedVault.open(join(store, 'blobs'), key)
    expect((await vault.get(entries.find(e => e.id === prepared.safety)!.files.a)).toString()).toBe('current')
  } finally { await rm(root, { recursive: true, force: true }) }
})



