import { it, expect } from 'vitest'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { openOrCreateKey } from '../src/storage/key-store'

const wrapKey = randomBytes(32)
const protector = {
  available: async () => true,
  encrypt: async (value: string) => { const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', wrapKey, iv); const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]); return Buffer.concat([iv, body, cipher.getAuthTag()]) },
  decrypt: async (bytes: Buffer) => { const decipher = createDecipheriv('aes-256-gcm', wrapKey, bytes.subarray(0, 12)); decipher.setAuthTag(bytes.subarray(-16)); return Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString('utf8') }
}

it('recovers an interrupted protected-key write when no data exists', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-key-interrupted-'))
  try {
    const key = randomBytes(32)
    await writeFile(join(root, `.key-pending-${'a'.repeat(32)}`), await protector.encrypt(key.toString('base64')))
    expect(await openOrCreateKey(root, protector)).toEqual(key)
    expect(await readdir(root)).toEqual(['key.protected'])
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('recovers an empty or incomplete pending key when the vault has no data', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-key-partial-'))
  try {
    await writeFile(join(root, `.key-pending-${'b'.repeat(32)}`), Buffer.from('partial'))
    const key = await openOrCreateKey(root, protector)
    expect(key).toHaveLength(32)
    expect(await openOrCreateKey(root, protector)).toEqual(key)
    expect(await readdir(root)).toEqual(['key.protected'])
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('does not replace or remove a pending key when existing data could depend on it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-key-existing-'))
  try {
    const pending = join(root, `.key-pending-${'c'.repeat(32)}`)
    const protectedKey = await protector.encrypt(randomBytes(32).toString('base64'))
    await writeFile(pending, protectedKey)
    await writeFile(join(root, 'existing-data'), 'fixture')
    await expect(openOrCreateKey(root, protector)).rejects.toThrow('missing')
    expect(await readFile(pending)).toEqual(protectedKey)
    expect(await readFile(join(root, 'existing-data'), 'utf8')).toBe('fixture')
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('rejects a wrong protector without replacing the published key or existing data', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-key-wrong-'))
  try {
    await openOrCreateKey(root, protector)
    await writeFile(join(root, 'existing-data'), 'fixture')
    const before = await readFile(join(root, 'key.protected'))
    const wrong = { ...protector, decrypt: async (bytes: Buffer) => { const cipher = createDecipheriv('aes-256-gcm', Buffer.alloc(32, 9), bytes.subarray(0, 12)); cipher.setAuthTag(bytes.subarray(-16)); return Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString('utf8') } }
    await expect(openOrCreateKey(root, wrong)).rejects.toThrow()
    expect(await readFile(join(root, 'key.protected'))).toEqual(before)
    expect(await readFile(join(root, 'existing-data'), 'utf8')).toBe('fixture')
  } finally { await rm(root, { recursive: true, force: true }) }
})
