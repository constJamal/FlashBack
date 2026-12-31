import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { estimateStorage, freeSpaceAt } from '../src/capture/estimate'
import { defaultPolicy } from '../src/storage/storage-policy'

const roots: string[] = []
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })
describe('storage estimate', () => {
  it('lists included and excluded paths without writing to the vault', async () => {
    const root = await mkdtemp(join(tmpdir(), 'fb-estimate-')); roots.push(root)
    const project = join(root, 'project'), vault = join(root, 'missing', 'vault')
    await mkdir(join(project, 'node_modules'), { recursive: true })
    await writeFile(join(project, 'node_modules', 'skip.txt'), 'skip')
    await writeFile(join(project, 'hello.txt'), 'hello')
    await writeFile(join(project, 'large.bin'), Buffer.alloc(12))
    const result = await estimateStorage(project, vault, { ...defaultPolicy(), maxFileBytes: 8 })
    expect(result.included).toEqual([{ path: 'hello.txt', size: 5 }])
    expect(result.excluded.map(x => x.path).sort()).toEqual(['large.bin', 'node_modules'])
    expect(result.logicalBytes).toBe(5)
    expect(result.estimatedBytes).toBeGreaterThan(5)
    expect(result.freeBytes).toBeGreaterThan(0)
    expect(await freeSpaceAt(vault)).toBeGreaterThan(0)
    const { access } = await import('node:fs/promises')
    await expect(access(vault)).rejects.toThrow()
  })
})
