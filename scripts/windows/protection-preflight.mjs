import { mkdtemp, copyFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'

const root = await mkdtemp(join(tmpdir(), 'flashback-protection-probe-'))
const script = join(root, 'agent-hook-v2.ps1')
const allowed = new Set(['PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP',
  'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)'])
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => allowed.has(k.toUpperCase())))
const shell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
try {
  await copyFile('packages/cli/src/agent-hook.ps1', script)
  const start = Date.now()
  let stdout = '', stderr = '', timedOut = false
  const child = spawn(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', script, '-Mode', 'Protect'],
    { env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  child.stdout.on('data', x => { stdout = (stdout + x).slice(0, 65536) })
  child.stderr.on('data', x => { stderr = (stderr + x).slice(0, 16000) })
  const timer = setTimeout(() => { timedOut = true; child.kill() }, 90000)
  child.stdin.on('error', () => {})
  child.stdin.end(JSON.stringify({ fixture: 'synthetic' }))
  const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve) })
  clearTimeout(timer)
  const valid = code === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(stdout)
  const categories = [['policy', /execution policy|running scripts is disabled|not digitally signed/i],
    ['access', /access is denied|unauthorizedaccess/i], ['assembly', /assembly|add-type/i]]
    .filter(([, re]) => re.test(stderr)).map(([name]) => name)
  console.log(JSON.stringify({ protectionValid: valid, elapsedMs: Date.now() - start, code, timedOut, categories }))
  if (!valid) process.exitCode = 1
  // The synthetic encrypted result is never printed.
} finally { await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) }
