import { realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative } from 'node:path'

/** Packaged builds never honor test overrides. */
export function applicationPaths(packaged: boolean, appData: string, localAppData: string, testRoot?: string) {
  if (!packaged && testRoot) {
    const temp = realpathSync(tmpdir())
    const root = realpathSync(testRoot)
    const rel = relative(temp.toLowerCase(), root.toLowerCase())
    if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith('../') || rel.startsWith('..\\')) throw new Error('Test root must be a temporary folder')
    return { profile: join(root, 'profile'), vault: join(root, 'Flashback', 'vault') }
  }
  return { profile: join(appData, 'Flashback', 'profile'), vault: join(localAppData, 'Flashback', 'vault') }
}
