import { spawn } from 'node:child_process'
import { join, resolve } from 'node:path'
import { readdir } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'

if (process.platform !== 'win32') throw new Error('Windows is required.')
const allowed = new Set(['PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP',
  'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)'])
const env = Object.fromEntries(Object.entries(process.env).filter(([k, v]) => v !== undefined && allowed.has(k.toUpperCase())))
const shell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const chunks = resolve('out/main/chunks')
const broker = (await readdir(chunks)).find(name => /^pipe-broker-.+\.ps1$/.test(name))
if (!broker) throw new Error('Build the Windows broker before preflight.')
const child = spawn(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-File',
  join(chunks, broker), 'flashback-probe-' + randomBytes(12).toString('hex'), String(process.pid)],
  { env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
let stdout = '', stderr = '', ready = false
const start = Date.now()
const timer = setTimeout(() => child.kill(), 120000)
child.stdout.on('data', c => {
  stdout = (stdout + c.toString()).slice(0, 4096)
  if (/^READY\r?$/m.test(stdout)) { ready = true; child.kill() }
})
child.stderr.on('data', c => { stderr = (stderr + c.toString()).slice(0, 16000) })
child.on('error', () => {})
child.on('close', code => {
  clearTimeout(timer)
  const categories = [
    ['execution-policy', /running scripts is disabled|not digitally signed|execution policy/i],
    ['compile', /add-type|compiler errors|type definition|compilation/i],
    ['access', /access is denied|unauthorizedaccess/i],
    ['missing-file', /cannot find|not recognized|does not exist/i]
  ].filter(([, re]) => re.test(stderr)).map(([name]) => name)
  console.log(JSON.stringify({ brokerReady: ready, elapsedMs: Date.now() - start, exitCode: code,
    stderrPresent: Boolean(stderr), stdoutPresent: Boolean(stdout), categories }))
  if (!ready) process.exitCode = 1
})
