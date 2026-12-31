import { expect, it } from 'vitest'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { projectVault } from '../src/main/vault-location'

it('rejects either direction of overlap and derives a stable separate project store', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-vault-location-'))
  try {
    const project = join(root, 'project'), vault = join(root, 'vault')
    await mkdir(project); await mkdir(vault)
    const inside = join(vault, 'inside'); await mkdir(inside)
    await expect(projectVault(root, vault)).rejects.toThrow('separate')
    await expect(projectVault(inside, vault)).rejects.toThrow('separate')
    const first = await projectVault(project, vault)
    expect(first.store).toMatch(/[a-f0-9]{64}$/)
    expect(await projectVault(project, vault)).toEqual(first)
    await expect(projectVault(project, join(project, 'not-created-vault'))).rejects.toThrow('separate')
  } finally { await rm(root, { recursive: true, force: true }) }
})
