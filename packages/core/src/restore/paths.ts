import { rejectWindowsReparsePoints } from './windows-attributes'
import { lstat, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'

export function validRestorePath(path: string): boolean {
  return typeof path === 'string' && path.length > 0 && path.length <= 4096 &&
    !/[\\:\x00-\x1f<>"|?*]/.test(path) && !isAbsolute(path) &&
    path.split('/').every(part => Boolean(part) && part !== '.' && part !== '..' &&
      !/[. ]$/.test(part) && !/^(?:\.git|__proto__|constructor|prototype)$/i.test(part) &&
      !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))
}

/** Check every existing component. Ordinary changes are rechecked before mutation. */
export async function checkedPath(root: string, name: string, allowDirectory = false): Promise<string> {
  if (!validRestorePath(name)) throw new Error('Unsupported path')
  const canonical = await realpath(root)
  const existing = [canonical]
  const parts = name.split('/')
  let path = canonical
  for (let i = 0; i < parts.length; i++) {
    path = join(path, parts[i])
    let info
    try { info = await lstat(path) }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error }
    if (info.isSymbolicLink() || (info.isFile() && info.nlink > 1) || (!info.isDirectory() && !info.isFile()) ||
      (i < parts.length - 1 && !info.isDirectory()) || (i === parts.length - 1 && !info.isFile() && !(allowDirectory && info.isDirectory()))) throw new Error('Unsupported file or link')
    existing.push(path)
    const rel = relative(canonical, await realpath(path))
    if (rel === '..' || rel.startsWith('..\\') || rel.startsWith('../') || isAbsolute(rel)) throw new Error('Outside project')
  }
  await rejectWindowsReparsePoints(existing)
  return path
}

