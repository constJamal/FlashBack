import { it, expect } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openOrCreateKey } from '../src/storage/key-store'

it('protects the key, reloads it, and refuses unavailable protection', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-key-'))
  const protector = { available: async () => true, encrypt: async (text: string) => Buffer.from(text.split('').reverse().join('')), decrypt: async (bytes: Buffer) => bytes.toString().split('').reverse().join('') }
  try {
    const first = await openOrCreateKey(root, protector)
    const stored = await readFile(join(root, 'key.protected'))
    expect(stored.includes(Buffer.from(first.toString('base64')))).toBe(false)
    expect(await openOrCreateKey(root, protector)).toEqual(first)
    await expect(openOrCreateKey(root, { ...protector, available: async () => false })).rejects.toThrow('unavailable')
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('refuses to create a replacement key when an existing vault lost its key', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-key-lost-'))
  const protector = { available: async () => true, encrypt: async (text: string) => Buffer.from(text), decrypt: async (bytes: Buffer) => bytes.toString() }
  try {
    await writeFile(join(root, 'existing-vault-marker'), 'existing')
    await expect(openOrCreateKey(root, protector)).rejects.toThrow('missing')
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('rejects an unreadable protected key without overwriting it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-key-corrupt-'))
  const protector = { available: async () => true, encrypt: async (text: string) => Buffer.from(text), decrypt: async () => { throw new Error('bad key') } }
  try {
    const path = join(root, 'key.protected')
    await writeFile(path, 'corrupt')
    await expect(openOrCreateKey(root, protector)).rejects.toThrow('bad key')
    expect(await readFile(path, 'utf8')).toBe('corrupt')
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('does not mistake a protector ENOENT for a missing key file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-key-provider-'))
  const protector = { available: async () => true, encrypt: async (text: string) => Buffer.from(text), decrypt: async () => { throw Object.assign(new Error('provider unavailable'), { code: 'ENOENT' }) } }
  try {
    const path = join(root, 'key.protected')
    await writeFile(path, 'protected')
    await expect(openOrCreateKey(root, protector)).rejects.toThrow('provider unavailable')
    expect(await readFile(path, 'utf8')).toBe('protected')
  } finally { await rm(root, { recursive: true, force: true }) }
})
