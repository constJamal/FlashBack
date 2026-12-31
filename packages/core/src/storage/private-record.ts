import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { lstat, mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'

/** Authenticated, atomic metadata. Names are fixed by the caller. */
export async function readPrivateRecord<T>(root: string, name: string, key: Buffer, validate: (value: unknown) => T): Promise<T | null> {
  if (!/^[a-z-]+\.enc$/.test(name) || key.length !== 32) throw new Error('Invalid metadata request')
  const path = join(root, name)
  let info
  try { info = await lstat(path) } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e }
  if (!info.isFile() || info.isSymbolicLink() || info.size < 32 || info.size > 16 * 1024 * 1024) throw new Error('Invalid metadata')
  const data = await readFile(path)
  if (data.subarray(0, 4).toString() !== 'FBM1') throw new Error('Invalid metadata')
  const cipher = createDecipheriv('aes-256-gcm', key, data.subarray(4, 16))
  cipher.setAAD(Buffer.from('flashback-metadata-v1:' + name)); cipher.setAuthTag(data.subarray(-16))
  return validate(JSON.parse(Buffer.concat([cipher.update(data.subarray(16, -16)), cipher.final()]).toString('utf8')))
}
export async function writePrivateRecord<T>(root: string, name: string, key: Buffer, value: T, validate: (value: unknown) => T, beforePublish?: () => Promise<void>) {
  if (!/^[a-z-]+\.enc$/.test(name) || key.length !== 32) throw new Error('Invalid metadata request')
  const plain = Buffer.from(JSON.stringify(validate(value)))
  if (plain.length > 16 * 1024 * 1024 - 32) throw new Error('Metadata too large')
  await mkdir(root, { recursive: true })
  if ((await lstat(root)).isSymbolicLink()) throw new Error('Invalid metadata directory')
  const nonce = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(Buffer.from('flashback-metadata-v1:' + name))
  const data = Buffer.concat([Buffer.from('FBM1'), nonce, cipher.update(plain), cipher.final(), cipher.getAuthTag()])
  const temp = join(root, '.metadata-' + randomBytes(16).toString('hex'))
  try {
    const handle = await open(temp, 'wx', 0o600)
    try { await handle.writeFile(data); await handle.sync() } finally { await handle.close() }
    await beforePublish?.()
    await rename(temp, join(root, name))
  } finally { await unlink(temp).catch(() => {}) }
}
