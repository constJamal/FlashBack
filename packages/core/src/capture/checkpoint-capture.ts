import { lstat, open, opendir, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import { rejectWindowsReparsePoints } from '../restore/windows-attributes'
import { defaultPolicy, exclusionReason, validatePolicy, type StoragePolicy } from '../storage/storage-policy'

/** Read stable files inside the project. Path swaps by a malicious process are out of scope. */
export async function captureFiles(root: string, save: (name: string, bytes: Buffer) => Promise<string>,
  options: { afterRead?: (path: string) => Promise<void>; concurrency?: number; policy?: StoragePolicy; inspectOnly?: (name: string, size: number) => void } = {}): Promise<{ files: Record<string, string>; skipped: Array<{ path: string; reason: string }>; complete: boolean }> {
  const canonical = await realpath(root)
  const policy = validatePolicy(options.policy ?? defaultPolicy())
  const files: Record<string, string> = Object.create(null)
  const skipped: Array<{ path: string; reason: string }> = []
  const limit = options.concurrency ?? 1
  if (!Number.isInteger(limit) || limit < 1 || limit > 32) throw new Error('Invalid capture concurrency')
  let complete = true, failure: unknown
  const pending = new Set<Promise<void>>()
  const skip = (path: string, reason: string, incomplete = false) => { skipped.push({ path, reason }); if (incomplete) complete = false }
  const outside = (path: string) => { const r = relative(canonical, path); return r === '..' || r.startsWith('../') || r.startsWith('..\\') || isAbsolute(r) }
  async function processEntry(path: string, name: string, depth: number): Promise<void> {
    const excluded = exclusionReason(name, policy)
    if (excluded) { skip(name, excluded); return }
    let info
    try { info = await lstat(path) } catch { skip(name, 'unavailable', true); return }
    if (info.isSymbolicLink()) { skip(name, 'link excluded', true); return }
    try { await rejectWindowsReparsePoints([path]) }
    catch { skip(name, 'reparse point or unavailable', true); return }
    let resolved: string
    try { resolved = await realpath(path) } catch { skip(name, 'unavailable', true); return }
    if (outside(resolved)) { skip(name, 'outside project', true); return }
    if (info.isDirectory()) { await walk(path, depth + 1); return }
    const sizeExcluded = exclusionReason(name, policy, info.size)
    if (sizeExcluded) { skip(name, sizeExcluded); return }
    if (!info.isFile() || info.nlink > 1 || info.size > 16 * 1024 * 1024) { skip(name, 'unsupported file', true); return }
    if (options.inspectOnly) { options.inspectOnly(name, info.size); return }
    let bytes: Buffer | undefined
    for (let attempt = 0; attempt < 3 && !bytes; attempt++) {
      try {
        const beforePath = await lstat(path)
        if (beforePath.isSymbolicLink() || !beforePath.isFile() || beforePath.nlink > 1 || outside(await realpath(path))) continue
        const handle = await open(path, 'r')
        let candidate: Buffer | undefined
        let start
        let end
        try {
          start = await handle.stat()
          if (start.size > policy.maxFileBytes || start.ino !== beforePath.ino || start.dev !== beforePath.dev) continue
          const buffer = Buffer.alloc(start.size + 1)
          let offset = 0
          while (offset < buffer.length) { const read = await handle.read(buffer, offset, buffer.length - offset, offset); if (!read.bytesRead) break; offset += read.bytesRead }
          end = await handle.stat()
          if (offset === start.size) candidate = buffer.subarray(0, offset)
        } finally { await handle.close() }
        await options.afterRead?.(path)
        const current = await lstat(path)
        if (candidate && !current.isSymbolicLink() && current.isFile() && current.nlink <= 1 && !outside(await realpath(path)) &&
          start.ino === end.ino && start.ino === current.ino && start.dev === end.dev && start.dev === current.dev &&
          start.size === end.size && end.size === current.size && start.mtimeMs === end.mtimeMs &&
          end.mtimeMs === current.mtimeMs && start.ctimeMs === end.ctimeMs) bytes = candidate
      } catch { /* retry */ }
    }
    if (!bytes) { skip(name, 'unstable or unreadable', true); return }
    files[name] = await save(name, bytes)
  }
  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > 32) { skip(relative(canonical, dir).replaceAll('\\', '/'), 'depth limit', true); return }
    let directory
    try { directory = await opendir(dir) }
    catch { skip(relative(canonical, dir).replaceAll('\\', '/') || '.', 'unavailable', true); return }
    for await (const entry of directory) {
      if (failure) break
      const path = join(dir, entry.name), name = relative(canonical, path).replaceAll('\\', '/')
      // Walk directories on the caller's stack so workers never wait for other workers.
      if (entry.isDirectory() || !entry.isFile()) { await processEntry(path, name, depth); continue }
      if (limit === 1) { await processEntry(path, name, depth); continue }
      let job: Promise<void>
      job = processEntry(path, name, depth).catch(error => { failure ??= error }).finally(() => pending.delete(job))
      pending.add(job)
      if (pending.size >= limit) await Promise.race(pending)
    }
  }
  try { await walk(canonical, 0) } finally { await Promise.all(pending) }
  if (failure) throw failure
  if (limit > 1) skipped.sort((a, b) => a.path.localeCompare(b.path) || a.reason.localeCompare(b.reason))
  return { files: limit > 1 ? Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b))) : files, skipped, complete }
}
