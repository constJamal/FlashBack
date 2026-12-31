import { cp, lstat, mkdtemp, readFile, realpath, rm, mkdir, writeFile, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { checkedPath } from '../../../../packages/core/src/restore/paths'
import type { KeepCandidate } from '../../../../packages/core/src/protection/keep-both'

/** A disposable working copy for testing. It is not a security sandbox. */
export async function withCandidateCopy<T>(project: string, candidate: KeepCandidate, signal: AbortSignal,
  run: (copy: string) => Promise<T>): Promise<T> {
  const source = await realpath(project)
  const root = await mkdtemp(join(tmpdir(), 'flashback-keep-both-'))
  const copy = join(root, 'project')
  let count = 0, bytes = 0
  const inside = (base: string, p: string) => {
    const rel = relative(base, p)
    return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)
  }
  try {
    if (inside(source, root)) throw new Error('Temporary folder is inside the project.')
    await cp(source, copy, { recursive: true, dereference: false, filter: async path => {
      if (signal.aborted || ++count > 100000) throw new Error('Copy limit reached.')
      if (path === source) return true
      const name = basename(path).toLowerCase()
      if (['.git', '.codex', '.claude', '.ssh', '.npmrc', '.env', 'credentials.json'].includes(name) ||
        name.startsWith('.env.') || /\.(?:pem|key|p12|pfx|p8|db|sqlite|sqlite3)$/.test(name)) return false
      const info = await lstat(path)
      if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile()) || info.isFile() && info.nlink !== 1) return false
      if (!inside(source, await realpath(path))) return false
      if (info.isFile()) bytes += info.size
      if (bytes > 2 * 1024 * 1024 * 1024) throw new Error('Copy size limit reached.')
      return true
    } })
    for (const change of candidate.changes) {
      if (signal.aborted) throw new Error('Copy cancelled.')
      const path = await checkedPath(copy, change.path)
      let current: Buffer | null = null
      try { current = await readFile(path) } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e }
      if (current === null ? change.current !== null : change.current === null || !current.equals(change.current))
        throw new Error('The working file changed or was excluded from the copy.')
      if (change.target === null) { if (current !== null) await unlink(path) }
      else { await mkdir(dirname(path), { recursive: true }); await writeFile(path, change.target) }
    }
    return await run(copy)
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) }
}
