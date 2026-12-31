import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { lstat, open, readFile, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { validRestorePath } from '../restore/paths'

export const MAX_FILE_BYTES = 16 * 1024 * 1024
export type StoragePolicy = { version: 1; exclusions: string[]; maxFileBytes: number }
const defaults = ['node_modules', 'dist', 'build', 'out', '.next', '.cache', '.turbo',
  'coverage', '.venv', '__pycache__', '.pytest_cache', '.mypy_cache']
export const defaultPolicy = (): StoragePolicy => ({ version: 1, exclusions: [...defaults], maxFileBytes: MAX_FILE_BYTES })
// Checkpoints written before policies existed used these built-in exclusions.
export const legacyPolicy = (): StoragePolicy => ({ version: 1, exclusions: ['node_modules', 'dist', 'build'], maxFileBytes: MAX_FILE_BYTES })

export function validatePolicy(value: unknown): StoragePolicy {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid storage policy')
  const p = value as StoragePolicy
  if (p.version !== 1 || !Number.isSafeInteger(p.maxFileBytes) || p.maxFileBytes < 1 || p.maxFileBytes > MAX_FILE_BYTES ||
    !Array.isArray(p.exclusions) || p.exclusions.length > 256 ||
    p.exclusions.some(rule => !validRestorePath(rule) || rule.length > 512) ||
    new Set(p.exclusions.map(rule => rule.toLowerCase())).size !== p.exclusions.length ||
    Buffer.byteLength(JSON.stringify(p)) > 128 * 1024) throw new Error('Invalid storage policy')
  return { version: 1, maxFileBytes: p.maxFileBytes, exclusions: [...p.exclusions] }
}

/** Bare names match any path component. Paths containing / are project-relative. */
export function exclusionReason(path: string, policy: StoragePolicy, size?: number): string | undefined {
  const parts = path.toLowerCase().split('/')
  if (parts.includes('.git')) return 'Git metadata excluded'
  if (/\.(sqlite|sqlite3|db)(-wal|-shm)?$/i.test(path)) return 'database excluded'
  const folded = path.toLowerCase()
  if (policy.exclusions.some(rule => {
    const r = rule.toLowerCase()
    return r.includes('/') ? folded === r || folded.startsWith(r + '/') : parts.includes(r)
  })) return 'excluded by project settings'
  if (size !== undefined && size > policy.maxFileBytes) return 'file exceeds project size limit'
}

export function protectedPath(path: string, policies: StoragePolicy[], size?: number): boolean {
  return policies.some(policy => Boolean(exclusionReason(path, policy, size)))
}

export async function readStoragePolicy(root: string, key: Buffer): Promise<StoragePolicy> {
  if (key.length !== 32) throw new Error('Invalid key')
  const path = join(root, 'storage-policy.enc')
  let info
  try { info = await lstat(path) } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return defaultPolicy()
    throw e
  }
  if (!info.isFile() || info.isSymbolicLink() || info.size < 32 || info.size > 150000) throw new Error('Invalid storage policy')
  const bytes = await readFile(path)
  if (bytes.subarray(0, 4).toString() !== 'FSP1') throw new Error('Invalid storage policy')
  const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(4, 16))
  decipher.setAAD(Buffer.from('flashback-storage-policy-v1')); decipher.setAuthTag(bytes.subarray(-16))
  return validatePolicy(JSON.parse(Buffer.concat([decipher.update(bytes.subarray(16, -16)), decipher.final()]).toString('utf8')))
}

export async function writeStoragePolicy(root: string, key: Buffer, value: StoragePolicy): Promise<void> {
  const policy = validatePolicy(value)
  if (key.length !== 32) throw new Error('Invalid key')
  const nonce = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(Buffer.from('flashback-storage-policy-v1'))
  const encrypted = Buffer.concat([Buffer.from('FSP1'), nonce, cipher.update(JSON.stringify(policy)), cipher.final(), cipher.getAuthTag()])
  const temporary = join(root, '.policy-' + randomBytes(16).toString('hex'))
  try {
    const file = await open(temporary, 'wx', 0o600)
    try { await file.writeFile(encrypted); await file.sync() } finally { await file.close() }
    await rename(temporary, join(root, 'storage-policy.enc'))
  } finally { await unlink(temporary).catch(() => {}) }
}
