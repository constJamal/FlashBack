import { expect, it } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { readRetention, writeRetention } from '../src/storage/retention-settings'

it('defaults to 20 and persists an encrypted configurable limit', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-retention-settings-')), key = randomBytes(32)
  try {
    expect(await readRetention(root, key)).toBe(20)
    await writeRetention(root, key, 7)
    expect(await readRetention(root, key)).toBe(7)
    const bytes = await readFile(join(root, 'settings.enc'))
    expect(bytes.includes(Buffer.from('"keep"'))).toBe(false)
    await expect(writeRetention(root, key, -1)).rejects.toThrow()
    expect(await readRetention(root, key)).toBe(7)
    await expect(readRetention(root, randomBytes(32))).rejects.toThrow()
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('refuses corrupt settings rather than resetting them silently', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-retention-corrupt-')), key = randomBytes(32)
  try {
    await writeRetention(root, key, 10)
    const path = join(root, 'settings.enc'), bytes = await readFile(path)
    bytes[bytes.length - 1] ^= 1; await writeFile(path, bytes)
    await expect(readRetention(root, key)).rejects.toThrow()
    expect(await readFile(path)).toEqual(bytes)
  } finally { await rm(root, { recursive: true, force: true }) }
})
