import { it, expect, vi } from 'vitest'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomBytes } from 'node:crypto'

const fault = vi.hoisted(() => ({ prefix: '', code: '' }))
vi.mock('node:fs/promises', async original => {
  const actual = await original<typeof import('node:fs/promises')>()
  return { ...actual, open: async (...args: Parameters<typeof actual.open>) => {
    const handle = await actual.open(...args)
    if (fault.prefix && String(args[0]).includes(fault.prefix)) {
      return new Proxy(handle, { get(target, name) {
        if (name === 'writeFile') return async () => { throw Object.assign(new Error('injected storage error'), { code: fault.code }) }
        const value = Reflect.get(target, name, target)
        return typeof value === 'function' ? value.bind(target) : value
      } })
    }
    return handle
  } }
})

for (const prefix of ['.pending-', '.index-']) for (const code of ['ENOSPC', 'EACCES']) {
  it(`preserves prior checkpoint on ${code} writing ${prefix}`, async () => {
    const root = await mkdtemp(join(tmpdir(), 'flashback-save-fault-'))
    const project = join(root, 'project'), store = join(root, 'store'), key = randomBytes(32)
    try {
      const { createCheckpoint } = await import('../src/capture/checkpoint-operation')
      const { CheckpointIndex } = await import('../src/storage/checkpoint-index')
      await mkdir(project); await writeFile(join(project, 'file.txt'), 'before')
      await createCheckpoint(project, store, key)
      const before = await (await CheckpointIndex.open(join(store, 'index'), key)).list()
      await writeFile(join(project, 'file.txt'), 'after')
      fault.prefix = prefix; fault.code = code
      await expect(createCheckpoint(project, store, key)).rejects.toThrow('injected storage error')
      fault.prefix = ''
      expect(await (await CheckpointIndex.open(join(store, 'index'), key)).list()).toEqual(before)
      await createCheckpoint(project, store, key)
      expect(await (await CheckpointIndex.open(join(store, 'index'), key)).list()).toHaveLength(2)
    } finally { fault.prefix = ''; await rm(root, { recursive: true, force: true }) }
  })
}
