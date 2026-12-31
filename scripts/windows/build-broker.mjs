import { mkdtemp, readFile, writeFile, copyFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

if (process.platform !== 'win32') throw new Error('Flashback builds require Windows.')
const execute = promisify(execFile)
const source = await readFile('apps/desktop/src/main/pipe-broker.ps1', 'utf8')
const match = source.match(/Add-Type -TypeDefinition @'\r?\n([\s\S]*?)\r?\n'@/)
if (!match) throw new Error('Broker source is missing.')
const chunks = 'out/main/chunks'
if (!(await readdir(chunks)).some(name => /^pipe-broker-.+\.ps1$/.test(name))) {
  throw new Error('Built broker script is missing.')
}
const work = await mkdtemp(join(tmpdir(), 'flashback-broker-build-'))
try {
  const cs = join(work, 'Broker.cs'), dll = join(work, 'flashback-pipe.dll')
  await writeFile(cs, match[1])
  const compiler = join(process.env.WINDIR || process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  await execute(compiler, ['/nologo', '/target:library', '/optimize+', '/out:' + dll, cs], { windowsHide: true })
  await copyFile(dll, join(chunks, 'flashback-pipe.dll'))
  console.log('Windows pipe broker compiled.')
} finally {
  await rm(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
}
