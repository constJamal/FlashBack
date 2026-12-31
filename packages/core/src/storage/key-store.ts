export interface KeyProtector { available(): Promise<boolean>; encrypt(value: string): Promise<Buffer>; decrypt(value: Buffer): Promise<string> }
import { mkdir, open, readFile, lstat, readdir, link, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'

/** Internal prototype: callers must provide an established OS-backed protector. */
export async function openOrCreateKey(root: string, protector: KeyProtector, hooks: { afterOpen?: () => Promise<void>; afterWrite?: () => Promise<void>; afterLink?: () => Promise<void> } = {}): Promise<Buffer> {
  if (!await protector.available()) throw new Error('Key protection unavailable')
  await mkdir(root, { recursive: true })
  if ((await lstat(root)).isSymbolicLink()) throw new Error('Invalid key directory')
  const path = join(root, 'key.protected')
  const decode = async (bytes: Buffer): Promise<Buffer> => {
    const encoded = await protector.decrypt(bytes)
    if (!/^[A-Za-z0-9+/]{43}=$/.test(encoded)) throw new Error('Invalid protected key')
    const key = Buffer.from(encoded, 'base64')
    if (key.length !== 32) throw new Error('Invalid protected key')
    return key
  }
  let existing
  try { existing = await lstat(path) }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  if (existing) {
    if (!existing.isFile() || existing.isSymbolicLink() || existing.size > 16384) throw new Error('Invalid protected key')
    const protectedKey = await readFile(path)
    const key = await decode(protectedKey)
    for (const name of await readdir(root)) {
      if (!/^\.key-pending-[a-f0-9]{32}$/.test(name)) continue
      const pending = join(root, name)
      const info = await lstat(pending)
      if (info.isFile() && !info.isSymbolicLink() && info.size === protectedKey.length && (await readFile(pending)).equals(protectedKey)) await unlink(pending)
    }
    return key
  }
  const entries = await readdir(root)
  if (entries.length) {
    if (entries.length !== 1 || !/^\.key-pending-[a-f0-9]{32}$/.test(entries[0])) throw new Error('Protected key missing from nonempty vault')
    const pending = join(root, entries[0])
    const info = await lstat(pending)
    if (!info.isFile() || info.isSymbolicLink()) throw new Error('Invalid pending protected key')
    const bytes = info.size <= 16384 ? await readFile(pending) : Buffer.alloc(0)
    let recovered: Buffer | undefined
    try { if (bytes.length) recovered = await decode(bytes) } catch { /* incomplete first key, and no vault data exists */ }
    if (recovered) {
      await link(pending, path)
      await unlink(pending)
      return recovered
    }
    await unlink(pending)
  }
  const key = randomBytes(32)
  const protectedKey = await protector.encrypt(key.toString('base64'))
  if (!protectedKey.length || protectedKey.length > 16384) throw new Error('Invalid protected key')
  const temporary = join(root, `.key-pending-${randomBytes(16).toString('hex')}`)
  try {
    const file = await open(temporary, 'wx', 0o600)
    try { await hooks.afterOpen?.(); await file.writeFile(protectedKey); await file.sync() } finally { await file.close() }
    await hooks.afterWrite?.()
    await link(temporary, path)
    await hooks.afterLink?.()
  } finally { await unlink(temporary).catch(() => {}) }
  return key
}
