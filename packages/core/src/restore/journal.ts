import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { lstat, open, readFile, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { validRestorePath } from './paths'

export type JournalOperation = { path: string; before: string | null; beforeHash: string | null; after: string | null; afterHash: string | null }
export type Transaction = { id: string; createdAt?: string; targetCheckpoint?: string; kind: 'restore' | 'undo' | 'redo'; safety: string; operations: JournalOperation[]; completed: string[]; temporary: string | null }
export type RestoreJournal = { version: 1; project: string; pending: Transaction | null; history: Transaction[] }
const hash = (v: unknown) => v === null || typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)
const id = (v: unknown) => typeof v === 'string' && /^[a-f0-9-]{36}$/.test(v)
function validTransaction(t: Transaction): boolean {
  return Boolean(t && id(t.id) && id(t.safety) && (t.targetCheckpoint === undefined || id(t.targetCheckpoint)) && (t.createdAt === undefined || typeof t.createdAt === 'string' && Number.isFinite(Date.parse(t.createdAt))) && ['restore', 'undo', 'redo'].includes(t.kind) &&
    Array.isArray(t.operations) && t.operations.every(op => op && validRestorePath(op.path) && hash(op.before) && hash(op.beforeHash) && hash(op.after) && hash(op.afterHash) &&
      (op.before === null) === (op.beforeHash === null) && (op.after === null) === (op.afterHash === null)) &&
    new Set(t.operations.map(op => op.path.toLowerCase())).size === t.operations.length &&
    Array.isArray(t.completed) && t.completed.every(p => t.operations.some(op => op.path === p)) &&
    (t.temporary === null || typeof t.temporary === 'string' && validRestorePath(t.temporary) &&
      /(?:^|\/)\.flashback-restore-[a-f0-9-]{36}$/.test(t.temporary) &&
      t.operations.some(op => op.path.split('/').slice(0, -1).join('/') === t.temporary!.split('/').slice(0, -1).join('/'))))
}
function validate(j: RestoreJournal) {
  if (!j || j.version !== 1 || typeof j.project !== 'string' || !j.project ||
    !Array.isArray(j.history) || !j.history.every(validTransaction) || (j.pending !== null && !validTransaction(j.pending))) throw new Error('Invalid restore journal')
}
export async function readRestoreJournal(root: string, key: Buffer): Promise<RestoreJournal | null> {
  const path = join(root, 'restore.enc')
  let info
  try { info = await lstat(path) } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error }
  if (!info.isFile() || info.isSymbolicLink() || info.size < 32 || info.size > 16 * 1024 * 1024) throw new Error('Invalid restore journal')
  const data = await readFile(path)
  if (data.subarray(0, 4).toString() !== 'FBR1') throw new Error('Invalid restore journal')
  const cipher = createDecipheriv('aes-256-gcm', key, data.subarray(4, 16))
  cipher.setAAD(Buffer.from('flashback-restore-v1')); cipher.setAuthTag(data.subarray(-16))
  const journal = JSON.parse(Buffer.concat([cipher.update(data.subarray(16, -16)), cipher.final()]).toString('utf8')) as RestoreJournal
  validate(journal)
  return journal
}
export async function writeRestoreJournal(root: string, key: Buffer, journal: RestoreJournal) {
  validate(journal)
  const nonce = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(Buffer.from('flashback-restore-v1'))
  const data = Buffer.concat([Buffer.from('FBR1'), nonce, cipher.update(JSON.stringify(journal)), cipher.final(), cipher.getAuthTag()])
  if (data.length > 16 * 1024 * 1024) throw new Error('Restore journal too large')
  const temporary = join(root, '.restore-journal-' + randomBytes(16).toString('hex'))
  try {
    const file = await open(temporary, 'wx', 0o600)
    try { await file.writeFile(data); await file.sync() } finally { await file.close() }
    await rename(temporary, join(root, 'restore.enc'))
  } finally { await unlink(temporary).catch(() => {}) }
}

