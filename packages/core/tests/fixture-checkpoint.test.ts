import { it, expect } from 'vitest'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomBytes } from 'node:crypto'
import { createFixtureCheckpoint } from '../src/capture/fixture-checkpoint'
import { CheckpointIndex } from '../src/storage/checkpoint-index'
import { EncryptedVault } from '../src/storage/encrypted-vault'

it('saves and reopens a fixture checkpoint without plaintext secrets', async () => {
  const base = await mkdtemp(join(tmpdir(), 'flashback-checkpoint-fixture-'))
  const project = join(base, 'project'); const store = join(base, 'store'); const key = randomBytes(32)
  try {
    await mkdir(project); await writeFile(join(project, 'secret-雪.txt'), 'SECRET_FIXTURE_MARKER')
    const result = await createFixtureCheckpoint(project, store, key)
    expect(result.status).toBe('complete')
    const entries = await (await CheckpointIndex.open(join(store, 'index'), key)).list()
    expect(entries).toHaveLength(1)
    const blob = entries[0].files['secret-雪.txt']
    expect((await (await EncryptedVault.open(join(store, 'blobs'), key)).get(blob)).toString()).toBe('SECRET_FIXTURE_MARKER')
    for (const folder of ['index', 'blobs']) for (const name of await readdir(join(store, folder))) {
      const data = await readFile(join(store, folder, name))
      expect(data.includes(Buffer.from('SECRET_FIXTURE_MARKER'))).toBe(false)
      expect(data.includes(Buffer.from('secret-雪'))).toBe(false)
    }
  } finally { await rm(base, { recursive: true, force: true }) }
})

it('does not commit incomplete captures or storage inside the project', async () => {
  const base = await mkdtemp(join(tmpdir(), 'flashback-checkpoint-fixture-'))
  const project = join(base, 'project'); const store = join(base, 'store'); const key = randomBytes(32)
  try {
    await mkdir(project); await symlink(tmpdir(), join(project, 'link'), 'junction')
    expect((await createFixtureCheckpoint(project, store, key)).status).toBe('incomplete')
    expect(await (await CheckpointIndex.open(join(store, 'index'), key)).list()).toHaveLength(0)
    await expect(createFixtureCheckpoint(project, join(project, 'history'), key)).rejects.toThrow('outside')
  } finally { await rm(base, { recursive: true, force: true }) }
})
