import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chooseProject } from '../src/main/project-dialog'

const folders: string[] = []
afterEach(async () => { await Promise.all(folders.splice(0).map(path => rm(path, { recursive: true, force: true }))) })
describe('project selection', () => {
  it('returns null when the native dialog is canceled', async () => {
    expect(await chooseProject(async () => ({ canceled: true, filePaths: [] }))).toBeNull()
  })
  it('returns the selected folder without creating any project files', async () => {
    const path = await mkdtemp(join(tmpdir(), 'flashback-'))
    folders.push(path)
    const result = await chooseProject(async () => ({ canceled: false, filePaths: [path] }))
    const canonical = await realpath(path)
    expect(result).toEqual({ path: canonical, name: canonical.split(/[\\/]/).at(-1) })
    expect(await readdir(path)).toEqual([])
  })
  it('rejects files and relative paths', async () => {
    const path = await mkdtemp(join(tmpdir(), 'flashback-'))
    folders.push(path)
    const file = join(path, 'example.txt')
    await writeFile(file, 'unchanged')
    await expect(chooseProject(async () => ({ canceled: false, filePaths: [file] }))).rejects.toThrow('directory')
    await expect(chooseProject(async () => ({ canceled: false, filePaths: ['relative'] }))).rejects.toThrow('absolute')
  })
})
