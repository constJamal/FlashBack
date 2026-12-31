import { randomBytes } from 'node:crypto'
import { it, expect } from 'vitest'
import { spawn } from 'node:child_process'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { minimalEnvironment } from '../src/environment'

it.skipIf(process.platform !== 'win32')('protects desktop binding and ignores other sessions without forwarding secrets', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-binding-'))
  const path = join(root, 'binding.dpapi')
  const script = resolve('packages/cli/src/desktop-hook.ps1')
  async function run(args: string[], input: string) {
    return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn('pwsh.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', script, ...args], { windowsHide: true, env: minimalEnvironment(), stdio: ['pipe', 'pipe', 'pipe'] })
      let stdout = ''; let stderr = ''
      const timer = setTimeout(() => { child.kill(); reject(new Error('Binding test timeout')) }, 8000)
      child.stdout.on('data', value => { stdout += value.toString() })
      child.stderr.on('data', value => { stderr += value.toString() })
      child.once('error', reject)
      child.once('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr }) })
      child.stdin.end(input)
    })
  }
  try {
    const secret = randomBytes(32).toString('hex')
    const binding = { token: secret, sessionId: 'expected-session', nodeExe: 'nonexistent.exe', helper: 'none', expiresAt: new Date(Date.now() + 60000).toISOString() }
    const result = await run(['-Mode', 'Protect'], JSON.stringify(binding))
    expect(result.code).toBe(0)
    const encrypted = Buffer.from(result.stdout, 'base64')
    expect(encrypted.length).toBeGreaterThan(0)
    expect(encrypted.includes(Buffer.from(secret))).toBe(false)
    await writeFile(path, encrypted)
    const ignored = await run(['-Mode', 'Forward', '-Binding', path], JSON.stringify({ session_id: 'other-session' }))
    expect(ignored).toEqual({ code: 0, stdout: '', stderr: '' })
    const unavailable = await run(['-Mode', 'Forward', '-Binding', path], JSON.stringify({ session_id: 'expected-session' }))
    expect(unavailable.code).toBe(0) // This test hook observes; it never blocks the agent.
    expect(unavailable.stderr).toContain('no capture proof recorded')
    expect(unavailable.stdout + unavailable.stderr).not.toContain(secret)
  } finally { await rm(root, { recursive: true, force: true }) }
})
