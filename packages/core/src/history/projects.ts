import { createHash } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { readPrivateRecord, writePrivateRecord } from '../storage/private-record'

export type SavedProject = { id: string; path: string; name: string }
export const projectId = (path: string) => createHash('sha256').update(path.toLowerCase()).digest('hex')
function validate(value: unknown): SavedProject[] {
  if (!Array.isArray(value) || value.length > 1000) throw new Error('Invalid project registry')
  const ids = new Set<string>()
  for (const p of value) {
    if (!p || typeof p.path !== 'string' || !isAbsolute(p.path) || p.path.length > 4096 ||
      typeof p.name !== 'string' || !p.name || p.name.length > 512 || p.id !== projectId(p.path) || ids.has(p.id))
      throw new Error('Invalid project registry')
    ids.add(p.id)
  }
  return value
}
export async function savedProjects(root: string, key: Buffer): Promise<SavedProject[]> {
  return await readPrivateRecord(root, 'projects.enc', key, validate) ?? []
}
export async function rememberProject(root: string, key: Buffer, path: string, name: string) {
  const projects = await savedProjects(root, key), id = projectId(path)
  const next = [...projects.filter(p => p.id !== id), { id, path, name }]
  await writePrivateRecord(root, 'projects.enc', key, next, validate)
  return next.at(-1)!
}
