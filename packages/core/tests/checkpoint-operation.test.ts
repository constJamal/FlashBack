import { it, expect, vi } from 'vitest'
import { mkdtemp, mkdir, writeFile, rm, symlink, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomBytes } from 'node:crypto'
import { createCheckpoint } from '../src/capture/checkpoint-operation'
import { CheckpointIndex } from '../src/storage/checkpoint-index'
import { EncryptedVault } from '../src/storage/encrypted-vault'

it('verifies encrypted content and publishes warnings as part of the encrypted record', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-op-')); const project = join(root, 'project'); const store = join(root, 'store'); const key = randomBytes(32)
  try {
    await mkdir(project); await writeFile(join(project, 'empty.txt'), ''); await writeFile(join(project, 'secret-雪.txt'), 'SECRET_TEST_VALUE')
    await mkdir(join(project, 'node_modules')); await symlink(tmpdir(), join(project, 'outside'), 'junction')
    const result = await createCheckpoint(project, store, key)
    expect(result.status).toBe('complete-with-warnings')
    expect(result.skipped.map(item => item.path)).toEqual(expect.arrayContaining(['node_modules', 'outside']))
    const records = await (await CheckpointIndex.open(join(store, 'index'), key)).list()
    expect(records).toHaveLength(1)
    expect(records[0].status).toBe('complete-with-warnings')
    expect(records[0].skipped).toEqual(result.skipped)
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('does not publish a checkpoint or damage the previous one if encrypted read-back fails', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-op-failure-')); const project = join(root, 'project'); const store = join(root, 'store'); const key = randomBytes(32)
  try {
    await mkdir(project); await writeFile(join(project, 'a.txt'), 'first')
    await createCheckpoint(project, store, key)
    const before = await (await CheckpointIndex.open(join(store, 'index'), key)).list()
    await writeFile(join(project, 'a.txt'), 'second')
    const original = EncryptedVault.prototype.get
    const spy = vi.spyOn(EncryptedVault.prototype, 'get').mockImplementation(async function (this: EncryptedVault, id) {
      const value = await original.call(this, id)
      return Buffer.concat([value, Buffer.from('corrupted')])
    })
    try { await expect(createCheckpoint(project, store, key)).rejects.toThrow() } finally { spy.mockRestore() }
    expect(await (await CheckpointIndex.open(join(store, 'index'), key)).list()).toEqual(before)
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('captures empty and binary files, records deletion, and leaves checkpoint metadata encrypted', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-op-contents-')); const project = join(root, 'project'); const store = join(root, 'store'); const key = randomBytes(32)
  try {
    await mkdir(project)
    await writeFile(join(project, 'empty.txt'), Buffer.alloc(0))
    await writeFile(join(project, 'secret-雪.bin'), Buffer.from([0, 1, 255, 12]))
    await createCheckpoint(project, store, key)
    await rm(join(project, 'secret-雪.bin'))
    await createCheckpoint(project, store, key)
    const entries = await (await CheckpointIndex.open(join(store, 'index'), key)).list()
    expect(entries).toHaveLength(2)
    expect(entries[1].deleted).toEqual(['secret-雪.bin'])
    expect(entries[1].parent).toBe(entries[0].id)
    expect((await readFile(join(store, 'index', 'index.enc'))).includes(Buffer.from('secret-雪.bin'))).toBe(false)
    const vault = await EncryptedVault.open(join(store, 'blobs'), key)
    expect(await vault.get(entries[0].files['empty.txt'])).toEqual(Buffer.alloc(0))
    expect(await vault.get(entries[0].files['secret-雪.bin'])).toEqual(Buffer.from([0, 1, 255, 12]))
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('captures supported Windows paths longer than 260 characters', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-long-')); const project = join(root, 'project'); const store = join(root, 'store'); const key = randomBytes(32)
  try {
    let folder = project; await mkdir(folder)
    for (let i = 0; i < 6; i++) { folder = join(folder, `segment-${i}-${'x'.repeat(35)}`); await mkdir(folder) }
    const filename = join(folder, 'long.txt')
    expect(filename.length).toBeGreaterThan(260)
    await writeFile(filename, 'long path fixture')
    const result = await createCheckpoint(project, store, key)
    expect(result.status).toBe('complete')
    const entries = await (await CheckpointIndex.open(join(store, 'index'), key)).list()
    expect(Object.keys(entries[0].files)).toHaveLength(1)
  } finally { await rm(root, { recursive: true, force: true }) }
})
