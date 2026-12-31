import { it, expect, vi } from 'vitest'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomBytes } from 'node:crypto'

const fault = vi.hoisted(() => ({ enabled: false }))
vi.mock('node:fs/promises', async original => {
  const actual = await original<typeof import('node:fs/promises')>()
  return { ...actual, open: async (...args: Parameters<typeof actual.open>) => {
    const handle = await actual.open(...args)
    if (fault.enabled && String(args[0]).includes('.pending-')) {
      return new Proxy(handle, { get(target, name) {
        if (name === 'writeFile') return async () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }) }
        const value = Reflect.get(target, name, target)
        return typeof value === 'function' ? value.bind(target) : value
      } })
    }
    return handle
  } }
})

it('removes an unfinished encrypted temporary blob after an injected disk-full write', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-vault-enospc-'))
  try {
    const { EncryptedVault } = await import('../src/storage/encrypted-vault')
    const vault = await EncryptedVault.open(root, randomBytes(32))
    fault.enabled = true
    await expect(vault.put(Buffer.from('SECRET_MARKER'))).rejects.toThrow('disk full')
    expect(await readdir(root)).toEqual([])
  } finally { fault.enabled = false; await rm(root, { recursive: true, force: true }) }
})
