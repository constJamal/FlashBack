import { it, expect, vi } from 'vitest'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const fault = vi.hoisted(() => ({ enabled: true }))
vi.mock('node:fs/promises', async original => {
  const actual = await original<typeof import('node:fs/promises')>()
  return { ...actual, open: async (...args: Parameters<typeof actual.open>) => {
    const handle = await actual.open(...args)
    if (fault.enabled && String(args[0]).includes('.key-pending-')) {
      return new Proxy(handle, { get(target, name) {
        if (name === 'writeFile') return async () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }) }
        const value = Reflect.get(target, name, target)
        return typeof value === 'function' ? value.bind(target) : value
      } })
    }
    return handle
  } }
})

it('removes a partial protected-key file after an injected disk-full error', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-key-write-'))
  const protector = { available: async () => true, encrypt: async () => Buffer.from('protected'), decrypt: async () => '' }
  try {
    const { openOrCreateKey } = await import('../src/storage/key-store')
    await expect(openOrCreateKey(root, protector)).rejects.toThrow('disk full')
    expect(await readdir(root)).toEqual([])
  } finally { fault.enabled = false; await rm(root, { recursive: true, force: true }) }
})
