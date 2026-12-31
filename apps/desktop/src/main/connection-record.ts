import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { lstat, open, readFile, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'

export async function atomicPrivateFile(path: string, bytes: Buffer) {
  const temp = path + '.pending-' + randomBytes(16).toString('hex')
  try {
    const file = await open(temp, 'wx', 0o600)
    try { await file.writeFile(bytes); await file.sync() } finally { await file.close() }
    await rename(temp, path)
  } finally { await unlink(temp).catch(() => {}) }
}
export type ConnectionRecord = { version: 1; command: string; original: string | null; connected: boolean; source?: 'codex' | 'claude'; executable?: string }
export function canResumeConnection(record: ConnectionRecord | null, source: 'codex' | 'claude', command: string, executable: string) {
  return !!record?.connected && (record.source ?? 'codex') === source && record.command === command && record.executable === executable
}
export async function readConnection(store: string, key: Buffer): Promise<ConnectionRecord | null> {
  const path = join(store, 'connection.enc')
  let info
  try { info = await lstat(path) } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e }
  if (!info.isFile() || info.isSymbolicLink() || info.size < 32 || info.size > 2 * 1024 * 1024) throw new Error('Invalid connection record')
  const data = await readFile(path)
  if (data.subarray(0, 4).toString() !== 'FBC1') throw new Error('Invalid connection record')
  const cipher = createDecipheriv('aes-256-gcm', key, data.subarray(4, 16))
  cipher.setAAD(Buffer.from('flashback-connection-v1')); cipher.setAuthTag(data.subarray(-16))
  const record = JSON.parse(Buffer.concat([cipher.update(data.subarray(16, -16)), cipher.final()]).toString())
  if (record.version !== 1 || typeof record.command !== 'string' || typeof record.connected !== 'boolean' ||
    record.original !== null && typeof record.original !== 'string' ||
    record.source !== undefined && !['codex', 'claude'].includes(record.source) ||
    record.executable !== undefined && (typeof record.executable !== 'string' || record.executable.length > 32767)) throw new Error('Invalid connection record')
  return record
}
export async function writeConnection(store: string, key: Buffer, record: ConnectionRecord) {
  const nonce = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(Buffer.from('flashback-connection-v1'))
  const data = Buffer.concat([Buffer.from('FBC1'), nonce, cipher.update(JSON.stringify(record)), cipher.final(), cipher.getAuthTag()])
  await atomicPrivateFile(join(store, 'connection.enc'), data)
  if (JSON.stringify(await readConnection(store, key)) !== JSON.stringify(record)) throw new Error('Connection backup verification failed')
}
