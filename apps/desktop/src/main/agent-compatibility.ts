import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { minimalEnvironment } from '../../../../packages/cli/src/environment'
import { testedVersion, testedVersions } from '../../../../packages/adapters/src/versions'

const run = promisify(execFile)
export async function agentVersion(source: 'codex' | 'claude') {
  try {
    const options = { windowsHide: true, timeout: 5000, env: minimalEnvironment(), maxBuffer: 4096 }
    const executable = (await run('where.exe', [source], options)).stdout.split(/\r?\n/)[0].trim()
    if (!executable.toLowerCase().endsWith('.exe')) return null
    return testedVersion(source, (await run(executable, ['--version'], options)).stdout.trim())
  } catch { return null }
}
export { testedVersions }
