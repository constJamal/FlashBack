import { lstat, mkdir, open, rename, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { checkedPath } from './paths'
import { hashBytes, type RestoreOperation } from './preview'

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'

/** Read only regular, singly-linked files and reject changes while reading. */
export async function currentHash(root: string, name: string): Promise<string | null> {
  const path = await checkedPath(root, name)
  let before
  try { before = await lstat(path) } catch (error) { if (missing(error)) return null; throw error }
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > 16 * 1024 * 1024) throw new Error('Unsupported file')
  const handle = await open(path, 'r')
  try {
    const start = await handle.stat()
    if (start.dev !== before.dev || start.ino !== before.ino) throw new Error('File changed')
    const bytes = await handle.readFile()
    const end = await handle.stat()
    await checkedPath(root, name)
    const after = await lstat(path)
    if (start.dev !== end.dev || start.ino !== end.ino || end.dev !== after.dev || end.ino !== after.ino ||
      start.size !== end.size || end.size !== after.size || start.mtimeMs !== end.mtimeMs ||
      end.mtimeMs !== after.mtimeMs || start.ctimeMs !== end.ctimeMs || after.nlink !== 1) throw new Error('File changed')
    return hashBytes(bytes)
  } finally { await handle.close() }
}

async function ensureParents(root: string, name: string) {
  const parts = name.split('/')
  for (let i = 1; i < parts.length; i++) {
    const parent = parts.slice(0, i).join('/')
    // Check a synthetic child so directories are accepted by checkedPath.
    const child = await checkedPath(root, parent + '/.flashback-path-check')
    try { await mkdir(dirname(child)) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
    await checkedPath(root, parent + '/.flashback-path-check')
  }
}

export type WriteHooks = { boundary?: (point: string, path: string, temporary?: string) => Promise<void>; authorize?: () => Promise<void> }
export async function applyFile(root: string, operation: RestoreOperation, content: Buffer | null, hooks: WriteHooks = {}): Promise<void> {
  if (operation.action === 'unchanged') return
  const desired = content === null ? null : hashBytes(content)
  if ((operation.action === 'delete') !== (content === null)) throw new Error('Invalid restore content')
  await hooks.authorize?.()
  if (await currentHash(root, operation.path) !== operation.expected) throw new Error('File changed')
  if (content === null) {
    const path = await checkedPath(root, operation.path)
    if (await currentHash(root, operation.path) !== operation.expected) throw new Error('File changed')
    await hooks.authorize?.()
    await unlink(path)
  } else {
    await hooks.authorize?.()
    await ensureParents(root, operation.path)
    const path = await checkedPath(root, operation.path)
    const tempName = [...operation.path.split('/').slice(0, -1), '.flashback-restore-' + randomUUID()].join('/')
    const temporary = join(dirname(path), tempName.split('/').at(-1)!)
    await hooks.boundary?.('beforeTemporary', operation.path, tempName)
    let created = false
    try {
      await hooks.authorize?.()
      const handle = await open(temporary, 'wx', 0o600)
      created = true
      try { await handle.writeFile(content); await handle.sync() } finally { await handle.close() }
      await hooks.boundary?.('afterTemporary', operation.path, tempName)
      if (await currentHash(root, operation.path) !== operation.expected) throw new Error('File changed')
      await checkedPath(root, operation.path)
      await hooks.authorize?.()
      await rename(temporary, path)
    } finally { if (created) await unlink(temporary).catch(() => {}) }
  }
  await hooks.boundary?.('afterWrite', operation.path)
  if (await currentHash(root, operation.path) !== desired) throw new Error('Restored file verification failed')
}

