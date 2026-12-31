import { it, expect } from 'vitest'
import { createCipheriv, createHmac, randomBytes } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EncryptedVault } from '../src/storage/encrypted-vault'

it('reads legacy blobs and reuses their content across compression versions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fb-legacy-blob-')), key = randomBytes(32)
  try {
    const content = Buffer.from('legacy content '.repeat(1000))
    const id = createHmac('sha256', key).update('flashback-blob-v1').update(Buffer.from([0])).update(content).digest('hex')
    const nonce = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, nonce)
    cipher.setAAD(Buffer.from(id, 'hex'))
    const legacy = Buffer.concat([Buffer.from('FBV1'), nonce, cipher.update(content), cipher.final(), cipher.getAuthTag()])
    await writeFile(join(root, id), legacy)
    const vault = await EncryptedVault.open(root, key)
    expect(await vault.get(id)).toEqual(content)
    expect(await vault.put(content)).toBe(id)
    expect(await readFile(join(root, id))).toEqual(legacy)
    expect(await readdir(root)).toEqual([id])
  } finally { key.fill(0); await rm(root, { recursive: true, force: true }) }
})

it('compresses useful content, leaves incompressible bytes raw and authenticates the format', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fb-compressed-blob-')), key = randomBytes(32)
  try {
    const vault = await EncryptedVault.open(root, key)
    const plain = Buffer.from('repeated private content\n'.repeat(4000)), random = randomBytes(4096)
    const compressed = await vault.put(plain), raw = await vault.put(random)
    const bytes = await readFile(join(root, compressed)), rawBytes = await readFile(join(root, raw))
    expect(bytes.subarray(0, 4).toString()).toBe('FBV2')
    expect(bytes.length).toBeLessThan(plain.length)
    expect(rawBytes.subarray(0, 4).toString()).toBe('FBV1')
    expect(await vault.get(compressed)).toEqual(plain)
    expect(await vault.get(raw)).toEqual(random)
    expect(await vault.put(plain)).toBe(compressed)
    const tampered = Buffer.from(bytes); tampered.write('FBV1', 0)
    await writeFile(join(root, compressed), tampered)
    await expect(vault.get(compressed)).rejects.toThrow()
  } finally { key.fill(0); await rm(root, { recursive: true, force: true }) }
})
