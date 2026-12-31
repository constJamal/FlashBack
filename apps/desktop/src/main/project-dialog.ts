import { basename, isAbsolute } from 'node:path'
import { realpath, stat } from 'node:fs/promises'
import type { Project } from '../shared/contracts'

export async function chooseProject(openDialog: () => Promise<{ canceled: boolean; filePaths: string[] }>): Promise<Project | null> {
  const result = await openDialog()
  if (result.canceled || result.filePaths.length === 0) return null
  const selected = result.filePaths[0]
  if (!isAbsolute(selected)) throw new Error('Expected an absolute directory path')
  const path = await realpath(selected)
  if (!(await stat(path)).isDirectory()) throw new Error('Expected a directory')
  return { path, name: basename(path) || path }
}
