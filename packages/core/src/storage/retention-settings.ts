import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { lstat, open, readFile, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'

function validate(keep: unknown): asserts keep is number {
  if (!Number.isSafeInteger(keep) || (keep as number) < 0 || (keep as number) > 100000) throw new Error('Invalid retention limit')
}

export async function readRetention(root: string, key: Buffer): Promise<number> {
  if (key.length !== 32) throw new Error('Invalid key')
  const path = join(root, 'settings.enc')
  let info
  try { info = await lstat(path) } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 20; throw error }
  if (!info.isFile() || info.isSymbolicLink() || info.size < 32 || info.size > 4096) throw new Error('Invalid settings')
  const bytes = await readFile(path)
  if (bytes.subarray(0, 4).toString() !== 'FBS1') throw new Error('Invalid settings')
  const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(4, 16))
  cipher.setAAD(Buffer.from('flashback-retention-v1')); cipher.setAuthTag(bytes.subarray(-16))
  const value = JSON.parse(Buffer.concat([cipher.update(bytes.subarray(16, -16)), cipher.final()]).toString('utf8'))
  if (!value || value.version !== 1) throw new Error('Invalid settings')
  validate(value.keep)
  return value.keep
}

export async function writeRetention(root: string, key: Buffer, keep: number): Promise<void> {
  validate(keep)
  if (key.length !== 32) throw new Error('Invalid key')
  const nonce = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(Buffer.from('flashback-retention-v1'))
  const encrypted = Buffer.concat([Buffer.from('FBS1'), nonce, cipher.update(JSON.stringify({ version: 1, keep })), cipher.final(), cipher.getAuthTag()])
  const temporary = join(root, `.settings-${randomBytes(16).toString('hex')}`)
  try {
    const file = await open(temporary, 'wx', 0o600)
    try { await file.writeFile(encrypted); await file.sync() } finally { await file.close() }
    await rename(temporary, join(root, 'settings.enc'))
  } finally { await unlink(temporary).catch(() => {}) }
}
