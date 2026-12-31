import { expect, it } from 'vitest'
import { randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { rememberProject, savedProjects } from '../src/history/projects'

it('persists isolated encrypted project identities and rejects damaged registries', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fb-project-registry-')), key = randomBytes(32)
  try {
    expect(await savedProjects(root, key)).toEqual([])
    const a = await rememberProject(root, key, join(root, 'private-a'), 'A')
    const b = await rememberProject(root, key, join(root, 'private-b'), 'B')
    expect((await savedProjects(root, key)).map(p => p.id)).toEqual([a.id, b.id])
    await rememberProject(root, key, a.path, 'Renamed')
    expect(await savedProjects(root, key)).toHaveLength(2)
    const path = join(root, 'projects.enc'), data = await readFile(path)
    expect(data.includes(Buffer.from('private-a'))).toBe(false)
    data[data.length - 1] ^= 1; await writeFile(path, data)
    await expect(savedProjects(root, key)).rejects.toThrow()
  } finally { key.fill(0); await rm(root, { recursive: true, force: true }) }
})
