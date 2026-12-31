import { opendir, open, realpath, lstat } from 'node:fs/promises'
import { join, relative, isAbsolute } from 'node:path'
import { createHash } from 'node:crypto'
import { performance } from 'node:perf_hooks'
export type ProbeResult = { files: number; bytes: number; durationMs: number; changedFiles: number; stable: boolean }

// Synthetic-fixture feasibility only. No project snapshots or plaintext history writes.
export async function scanProbe(root: string, previous?: Map<string, string>): Promise<{ result: ProbeResult; hashes: Map<string, string> }> {
  const start = performance.now()
  const canonicalRoot = await realpath(root)
  const hashes = new Map<string, string>()
  const result: ProbeResult = { files: 0, bytes: 0, durationMs: 0, changedFiles: 0, stable: true }
  async function scan(folder: string, depth: number) {
    if (depth > 32) { result.stable = false; return }
    const directory = await opendir(folder)
    for await (const item of directory) {
      if (result.files >= 30000 || result.bytes >= 128 * 1024 * 1024 || performance.now() - start > 30000) { result.stable = false; break }
      if (['.git', 'node_modules'].includes(item.name)) continue
      const path = join(folder, item.name)
      try {
        const info = await lstat(path)
        if (info.isSymbolicLink()) { result.stable = false; continue }
        const canonical = await realpath(path)
        const rel = relative(canonicalRoot, canonical)
        if (rel === '..' || rel.startsWith('..\\') || rel.startsWith('../') || isAbsolute(rel)) { result.stable = false; continue }
        if (info.isDirectory()) { await scan(path, depth + 1); continue }
        if (!info.isFile() || info.size > 2 * 1024 * 1024) { result.stable = false; continue }
        const handle = await open(path, 'r')
        try {
          const before = await handle.stat()
          if (before.size > 2 * 1024 * 1024) { result.stable = false; continue }
          const buffer = Buffer.alloc(before.size + 1)
          let length = 0
          while (length < buffer.length) {
            const read = await handle.read(buffer, length, buffer.length - length, length)
            if (!read.bytesRead) break
            length += read.bytesRead
          }
          const after = await handle.stat()
          if (before.ino !== info.ino || before.size !== after.size || before.mtimeMs !== after.mtimeMs || after.ctimeMs !== before.ctimeMs || length !== before.size) { result.stable = false; continue }
          hashes.set(relative(canonicalRoot, path), createHash('sha256').update(buffer.subarray(0, length)).digest('hex'))
          result.files++; result.bytes += length
        } finally { await handle.close() }
      } catch { result.stable = false }
    }
  }
  await scan(canonicalRoot, 0)
  if (previous !== undefined) {
    for (const [path, hash] of hashes) if (previous.get(path) !== hash) result.changedFiles++
    for (const path of previous.keys()) if (!hashes.has(path)) result.changedFiles++
  }
  result.durationMs = Math.round((performance.now() - start) * 100) / 100
  return { result, hashes }
}
