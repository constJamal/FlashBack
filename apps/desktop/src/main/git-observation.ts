import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { minimalEnvironment } from '../../../../packages/cli/src/environment'

const run = promisify(execFile)
/** Read local commit IDs without modifying Git or reading commit messages. */
export async function observedCommits(project: string): Promise<string[]> {
  try {
    await lstat(join(project, '.git'))
    const result = await run('git.exe', ['-C', project, 'rev-list', '--max-count=101', 'HEAD'], {
      windowsHide: true, timeout: 3000, maxBuffer: 16384, env: { ...minimalEnvironment(), GIT_OPTIONAL_LOCKS: '0' }
    })
    const heads = result.stdout.trim().split(/\r?\n/)
    return heads.every(h => /^[a-f0-9]{40,64}$/.test(h)) ? heads : []
  } catch { return [] }
}
