import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'

async function physicalCandidate(path: string): Promise<string> {
  try { await lstat(path); return await realpath(path) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    const parent = dirname(path)
    if (parent === path) throw error
    return join(await physicalCandidate(parent), basename(path))
  }
}

function contains(parent: string, child: string): boolean {
  const rel = relative(parent.toLowerCase(), child.toLowerCase())
  return !rel || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..\\`) && !rel.startsWith('../'))
}

/** Only called in the main process, after a user selects a project. */
export async function projectVault(project: string, vault: string): Promise<{ project: string; store: string }> {
  const root = await realpath(project)
  const actualVault = await physicalCandidate(resolve(vault))
  if (contains(root, actualVault) || contains(actualVault, root)) throw new Error('The project and Flashback vault must be separate folders.')
  const id = createHash('sha256').update(root.toLowerCase()).digest('hex')
  const store = join(actualVault, id)
  try {
    const info = await lstat(store)
    if (info.isSymbolicLink() || !info.isDirectory() || !contains(actualVault, await realpath(store))) throw new Error('Invalid project vault')
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  return { project: root, store }
}
