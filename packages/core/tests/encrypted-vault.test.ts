import { describe, expect, it } from 'vitest'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { EncryptedVault } from '../src/storage/encrypted-vault'

describe('encrypted vault', () => {
  it('persists encrypted deduplicated bytes and authenticates them across restarts', async () => {
    const root = await mkdtemp(join(tmpdir(), 'flashback-vault-test-'))
    const key = randomBytes(32)
    const content = Buffer.from('PRIVATE_SECRET_MARKER_123')
    try {
      const vault = await EncryptedVault.open(root, key)
      const id = await vault.put(content)
      expect(await vault.put(content)).toBe(id)
      expect(await readdir(root)).toHaveLength(1)
      const disk = await readFile(join(root, id))
      expect(disk.includes(content)).toBe(false)
      expect(await (await EncryptedVault.open(root, key)).get(id)).toEqual(content)
      await expect((await EncryptedVault.open(root, randomBytes(32))).get(id)).rejects.toThrow()
    } finally { await rm(root, { recursive: true, force: true }) }
  })
  it('fails closed on tampered ciphertext and invalid ids', async () => {
    const root = await mkdtemp(join(tmpdir(), 'flashback-vault-test-'))
    try {
      const vault = await EncryptedVault.open(root, randomBytes(32))
      const id = await vault.put(Buffer.from('sample'))
      const { writeFile } = await import('node:fs/promises')
      const bytes = await readFile(join(root, id)); bytes[bytes.length - 1] ^= 1
      await writeFile(join(root, id), bytes)
      await expect(vault.get(id)).rejects.toThrow()
      await expect(vault.get('../outside')).rejects.toThrow()
    } finally { await rm(root, { recursive: true, force: true }) }
  })
})
