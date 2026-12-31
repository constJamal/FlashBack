import { it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { windowsPowerShell } from '../src/environment'

it.skipIf(process.platform !== 'win32')('protects a hook binding with the Windows account and forwards without logging secrets', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fb-binding-'))
  const script = resolve('packages/cli/src/agent-hook.ps1'), binding = join(root, 'binding.dpapi'), helper = join(root, 'helper.cjs')
  const pwsh = (args: string[], input: string) => execFileSync(windowsPowerShell(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', script, ...args], { input, encoding: 'utf8', timeout: 15000 })
  try {
    await writeFile(helper, "let s='';process.stdin.on('data',c=>s+=c);process.stdin.on('end',()=>process.stdout.write(JSON.stringify({ok:process.env.FLASHBACK_TOKEN==='test-secret' && JSON.parse(s).test===true})))")
    const config = { nodeExe: process.execPath, helper, token: 'test-secret', pipe: 'test-pipe', projectId: 'test', root, source: 'codex' }
    const encrypted = Buffer.from(pwsh(['-Mode', 'Protect'], JSON.stringify(config)), 'base64')
    expect(encrypted.includes(Buffer.from('test-secret'))).toBe(false)
    await writeFile(binding, encrypted)
    expect(JSON.parse(pwsh(['-Mode', 'Forward', '-Binding', binding], '{"test":true}'))).toEqual({ ok: true })
    await writeFile(binding, 'corrupt')
    expect(JSON.parse(pwsh(['-Mode', 'Forward', '-Binding', binding], '{}')).systemMessage).toContain('unavailable')
    expect((await readFile(binding)).toString()).toBe('corrupt')
  } finally { await rm(root, { recursive: true, force: true }) }
})
