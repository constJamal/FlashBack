import { expect, it } from 'vitest'
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomBytes } from 'node:crypto'
import { createCheckpoint } from '../src/capture/checkpoint-operation'
import { CheckpointIndex } from '../src/storage/checkpoint-index'
import { previewRestore, selectCheckpoint } from '../src/restore/preview'
import { validRestorePath } from '../src/restore/paths'

it('previews creates, overwrites, unchanged files and only proven newer deletions without writes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-preview-')), project = join(root, 'project'), store = join(root, 'store'), key = randomBytes(32)
  try {
    await mkdir(project)
    for (const name of ['a', 'b', 'c']) await writeFile(join(project, name), 'old')
    await createCheckpoint(project, store, key)
    const first = (await (await CheckpointIndex.open(join(store, 'index'), key)).list())[0]
    await writeFile(join(project, 'a'), 'new'); await rm(join(project, 'b'))
    await writeFile(join(project, 'new'), 'newer')
    await createCheckpoint(project, store, key)
    await writeFile(join(project, 'unknown'), 'external')
    const preview = await previewRestore(project, store, key, { kind: 'checkpoint', checkpoint: first.id })
    expect(Object.fromEntries(preview.operations.map(op => [op.path, op.action]))).toEqual({ a: 'overwrite', b: 'create', c: 'unchanged' })
    expect(preview.warnings).toContainEqual(expect.objectContaining({ path: 'unknown' }))
    expect(preview.warnings).toContainEqual(expect.objectContaining({ path: 'new' }))
    expect(await readFile(join(project, 'a'), 'utf8')).toBe('new')
    await writeFile(join(project, 'b'), 'old')
    const afterMissingRestored = await previewRestore(project, store, key, { kind: 'checkpoint', checkpoint: first.id })
    expect(afterMissingRestored.operations).toContainEqual(expect.objectContaining({ path: 'new', action: 'delete' }))
    const single = await previewRestore(project, store, key, { kind: 'file', checkpoint: first.id, path: 'a' })
    expect(single.operations).toHaveLength(1)
    const entries = await (await CheckpointIndex.open(join(store, 'index'), key)).list()
    expect(selectCheckpoint(entries, { kind: 'time', at: entries[0].createdAt }).id).toBe(first.id)
    expect(() => selectCheckpoint(entries, { kind: 'turn', id: 'x' })).toThrow('unavailable')
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('rejects dangerous paths and does not restore through links', async () => {
  for (const path of ['../x', '/x', 'C:/x', 'a/.git/config', 'a\\b', 'CON.txt', 'a:stream']) expect(validRestorePath(path)).toBe(false)
  const root = await mkdtemp(join(tmpdir(), 'flashback-preview-link-')), project = join(root, 'project'), store = join(root, 'store'), key = randomBytes(32)
  try {
    await mkdir(project); await mkdir(join(project, 'folder')); await writeFile(join(project, 'folder', 'file'), 'old'); await createCheckpoint(project, store, key)
    const first = (await (await CheckpointIndex.open(join(store, 'index'), key)).list())[0]
    await rm(join(project, 'folder'), { recursive: true }); await mkdir(join(root, 'outside')); await writeFile(join(root, 'outside', 'file'), 'outside')
    await symlink(join(root, 'outside'), join(project, 'folder'), 'junction')
    const preview = await previewRestore(project, store, key, { kind: 'file', checkpoint: first.id, path: 'folder/file' })
    expect(preview.operations).toEqual([])
    expect(await readFile(join(root, 'outside', 'file'), 'utf8')).toBe('outside')
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('rejects a changed preview', async () => {
  const { assertFreshPreview } = await import('../src/restore/preview')
  const original = { id: 'a', checkpoint: 'b', operations: [], warnings: [], fingerprint: 'first' }
  expect(() => assertFreshPreview(original, { ...original, fingerprint: 'second' })).toThrow('new preview')
  expect(() => assertFreshPreview(original, { ...original, id: 'other' })).not.toThrow()
})

