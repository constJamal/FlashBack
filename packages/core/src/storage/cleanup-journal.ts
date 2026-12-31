import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { link, lstat, open, readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { Checkpoint } from './checkpoint-index'

export type CleanupJournal = { version: 1; before: string; after: string; blobs: string[] }
export function entriesDigest(entries: Checkpoint[]): string { return createHash('sha256').update(JSON.stringify(entries)).digest('hex') }

export async function readCleanupJournal(root: string, key: Buffer): Promise<CleanupJournal | null> {
  const path = join(root, 'cleanup.enc')
  let info
  try { info = await lstat(path) } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error }
  if (!info.isFile() || info.isSymbolicLink() || info.size < 32 || info.size > 16 * 1024 * 1024) throw new Error('Invalid cleanup journal')
  const bytes = await readFile(path)
  if (bytes.subarray(0, 4).toString() !== 'FBJ1') throw new Error('Invalid cleanup journal')
  const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(4, 16))
  cipher.setAAD(Buffer.from('flashback-cleanup-v1')); cipher.setAuthTag(bytes.subarray(-16))
  const value = JSON.parse(Buffer.concat([cipher.update(bytes.subarray(16, -16)), cipher.final()]).toString('utf8'))
  if (!value || value.version !== 1 || typeof value.before !== 'string' || !/^[a-f0-9]{64}$/.test(value.before) || typeof value.after !== 'string' || !/^[a-f0-9]{64}$/.test(value.after) || value.before === value.after || !Array.isArray(value.blobs) || value.blobs.some((id: unknown) => typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) || new Set(value.blobs).size !== value.blobs.length) throw new Error('Invalid cleanup journal')
  return value
}

export async function writeCleanupJournal(root: string, key: Buffer, journal: CleanupJournal): Promise<void> {
  const nonce = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(Buffer.from('flashback-cleanup-v1'))
  const data = Buffer.concat([Buffer.from('FBJ1'), nonce, cipher.update(JSON.stringify(journal)), cipher.final(), cipher.getAuthTag()])
  if (data.length > 16 * 1024 * 1024) throw new Error('Cleanup journal too large')
  const temporary = join(root, `.cleanup-tmp-${randomBytes(16).toString('hex')}`)
  try {
    const file = await open(temporary, 'wx', 0o600)
    try { await file.writeFile(data); await file.sync() } finally { await file.close() }
    await link(temporary, join(root, 'cleanup.enc'))
  } finally { await unlink(temporary).catch(() => {}) }
}
