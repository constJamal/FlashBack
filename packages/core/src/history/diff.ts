import { lstat, open } from 'node:fs/promises'
import { join } from 'node:path'
import { TextDecoder } from 'node:util'
import { EncryptedVault } from '../storage/encrypted-vault'
import { legacyPolicy, protectedPath, readStoragePolicy } from '../storage/storage-policy'
import { checkedPath, validRestorePath } from '../restore/paths'
import { readHistoryRecords, validCheckpointId } from './tree'
import type { Checkpoint } from '../storage/checkpoint-index'

export const DIFF_BYTES = 256 * 1024
const MAX_LINES = 2000, MAX_CELLS = 1_000_000
export type DiffRequest = { checkpoint: string; path: string; comparison: 'parent' | 'checkpoint' | 'working'; other?: string }
export type DiffRow = { kind: 'equal' | 'added' | 'removed' | 'changed'; left: number | null; right: number | null; before: string; after: string }
type Info = { size: number; encoding: string; endings: string }
export type FileDiff = { state: 'text' | 'binary' | 'limited' | 'unavailable'; reason?: string; left: Info | null; right: Info | null; rows: DiffRow[] }
export function validDiffRequest(value: unknown): value is DiffRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const r = value as DiffRequest
  return Object.keys(r).every(k => ['checkpoint', 'path', 'comparison', 'other'].includes(k)) &&
    validCheckpointId(r.checkpoint) && typeof r.path === 'string' && validRestorePath(r.path) &&
    ['parent', 'checkpoint', 'working'].includes(r.comparison) &&
    (r.comparison === 'checkpoint' ? validCheckpointId(r.other) : r.other === undefined)
}
function decode(bytes: Buffer): { text: string; info: Info } | null {
  let encoding = 'UTF-8', data = bytes
  if (bytes[0] === 0xff && bytes[1] === 0xfe) { encoding = 'UTF-16 LE'; data = bytes.subarray(2) }
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) { encoding = 'UTF-16 BE'; data = bytes.subarray(2) }
  else if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) data = bytes.subarray(3)
  try {
    const text = new TextDecoder(encoding === 'UTF-8' ? 'utf-8' : encoding === 'UTF-16 LE' ? 'utf-16le' : 'utf-16be', { fatal: true }).decode(data)
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)) return null
    const crlf = (text.match(/\r\n/g) ?? []).length
    const lf = (text.match(/(?<!\r)\n/g) ?? []).length, cr = (text.match(/\r(?!\n)/g) ?? []).length
    const endings = [crlf ? 'CRLF' : '', lf ? 'LF' : '', cr ? 'CR' : ''].filter(Boolean).join(' / ') || 'None'
    return { text, info: { size: bytes.length, encoding, endings } }
  } catch { return null }
}
function lines(text: string): string[] {
  if (!text) return []
  const result = text.split(/\r\n|\n|\r/)
  if (result.at(-1) === '') result.pop()
  return result
}
/** Bounded LCS. Line endings are reported separately from line content. */
export function diffLines(a: string[], b: string[]): DiffRow[] | null {
  if (a.length > MAX_LINES || b.length > MAX_LINES || (a.length + 1) * (b.length + 1) > MAX_CELLS) return null
  const width = b.length + 1, table = new Uint32Array((a.length + 1) * width)
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--)
    table[i * width + j] = a[i] === b[j] ? 1 + table[(i + 1) * width + j + 1] : Math.max(table[(i + 1) * width + j], table[i * width + j + 1])
  const rows: DiffRow[] = []
  let i = 0, j = 0
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      rows.push({ kind: 'equal', left: i + 1, right: j + 1, before: a[i], after: b[j] }); i++; j++; continue
    }
    const removed: Array<{ n: number; text: string }> = [], added: Array<{ n: number; text: string }> = []
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] === b[j]) break
      if (i < a.length && (j === b.length || table[(i + 1) * width + j] >= table[i * width + j + 1])) { removed.push({ n: i + 1, text: a[i] }); i++ }
      else { added.push({ n: j + 1, text: b[j] }); j++ }
    }
    for (let n = 0; n < Math.max(removed.length, added.length); n++) rows.push({
      kind: removed[n] && added[n] ? 'changed' : removed[n] ? 'removed' : 'added',
      left: removed[n]?.n ?? null, right: added[n]?.n ?? null, before: removed[n]?.text ?? '', after: added[n]?.text ?? ''
    })
  }
  return rows
}
async function workingBytes(project: string, path: string, max: number): Promise<Buffer | null> {
  const full = await checkedPath(project, path)
  let initial
  try { initial = await lstat(full) } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e }
  if (!initial.isFile() || initial.nlink !== 1 || initial.size > max) throw new Error('Working file unavailable or too large')
  const handle = await open(full, 'r')
  try {
    const before = await handle.stat()
    if (before.dev !== initial.dev || before.ino !== initial.ino || before.size > max) throw new Error('File changed')
    const bytes = Buffer.alloc(before.size + 1)
    let offset = 0
    while (offset < bytes.length) { const read = await handle.read(bytes, offset, bytes.length - offset, offset); if (!read.bytesRead) break; offset += read.bytesRead }
    const after = await handle.stat(); await checkedPath(project, path)
    const end = await lstat(full)
    if (offset !== before.size || before.dev !== after.dev || before.ino !== after.ino || after.ino !== end.ino ||
      before.size !== after.size || after.size !== end.size || before.mtimeMs !== after.mtimeMs || after.mtimeMs !== end.mtimeMs ||
      before.ctimeMs !== after.ctimeMs || end.nlink !== 1) throw new Error('File changed')
    return bytes.subarray(0, offset)
  } finally { await handle.close() }
}
export async function compareHistory(project: string, store: string, key: Buffer, request: DiffRequest): Promise<FileDiff> {
  if (!validDiffRequest(request)) throw new Error('Invalid comparison')
  const empty = (state: FileDiff['state'], reason: string): FileDiff => ({ state, reason, left: null, right: null, rows: [] })
  const records = await readHistoryRecords(store, key), selected = records.find(r => r.id === request.checkpoint)
  if (!selected) return empty('unavailable', 'Checkpoint unavailable')
  if (request.comparison === 'parent' && selected.unknownAfterRestore)
    return empty('unavailable', 'Parent checkpoint is unknown')
  const other = request.comparison === 'checkpoint' ? records.find(r => r.id === request.other) :
    request.comparison === 'parent' && selected.parent ? records.find(r => r.id === selected.parent) : undefined
  if ((request.comparison === 'checkpoint' || request.comparison === 'parent' && selected.parent) && !other)
    return empty('unavailable', 'Comparison checkpoint unavailable')
  const vault = await EncryptedVault.open(join(store, 'blobs'), key, true)
  async function version(record?: Checkpoint): Promise<Buffer | null> {
    if (!record) return null
    if (protectedPath(request.path, [record.policy ?? legacyPolicy()]) || record.skipped?.some(s =>
      s.path === '.' || request.path === s.path || request.path.startsWith(s.path + '/'))) throw new Error('File was excluded or unavailable')
    return Object.hasOwn(record.files, request.path) ? vault.get(record.files[request.path]) : null
  }
  try {
    let left: Buffer | null, right: Buffer | null
    if (request.comparison === 'working') {
      const policy = await readStoragePolicy(store, key)
      if (protectedPath(request.path, [policy])) return empty('unavailable', 'Working file is excluded')
      await checkedPath(project, request.path)
      left = await version(selected); right = await workingBytes(project, request.path, Math.min(DIFF_BYTES, policy.maxFileBytes))
    } else { left = await version(other); right = await version(selected) }
    if ((left?.length ?? 0) > DIFF_BYTES || (right?.length ?? 0) > DIFF_BYTES) return empty('limited', 'File exceeds the 256 KiB comparison limit')
    const a = left === null ? null : decode(left), b = right === null ? null : decode(right)
    if (left !== null && !a || right !== null && !b) return { ...empty('binary', 'Binary or unsupported text encoding'), left: left ? { size: left.length, encoding: 'Binary', endings: '' } : null, right: right ? { size: right.length, encoding: 'Binary', endings: '' } : null }
    const rows = diffLines(lines(a?.text ?? ''), lines(b?.text ?? ''))
    if (!rows) return empty('limited', 'Comparison exceeds the line or complexity limit')
    return { state: 'text', left: a?.info ?? null, right: b?.info ?? null, rows }
  } catch { return empty('unavailable', 'File content is unavailable, excluded, or changed while reading') }
}
