import { lstat, readdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'

/** Caller must run in the desktop storage queue. Does not follow links. */
export async function recoverTemporaryFiles(root: string): Promise<number> {
  let removed = 0
  for (const [folder, pattern] of [['index', /^\.index-[a-f0-9]{32}$/], ['blobs', /^\.pending-[a-f0-9]{32}$/], ['', /^\.(?:settings|policy|cleanup-tmp)-[a-f0-9]{32}$/]] as const) {
    const dir = join(root, folder)
    let info
    try { info = await lstat(dir) } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error }
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Invalid storage directory')
    for (const name of await readdir(dir)) {
      if (!pattern.test(name)) continue
      const path = join(dir, name)
      const entry = await lstat(path)
      if (!entry.isFile() || entry.isSymbolicLink()) throw new Error('Unsafe temporary file')
      await unlink(path); removed++
    }
  }
  return removed
}
