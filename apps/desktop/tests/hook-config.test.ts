import { it, expect } from 'vitest'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { planCodexHooks, applyCodexHooks, hookExecutable } from '../src/main/hook-config'

it('uses shell-compatible PowerShell paths for Claude hooks without changing Codex commands', () => {
  const path = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
  expect(hookExecutable('claude', path)).toBe('C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe')
  expect(hookExecutable('codex', path)).toBe(path)
})

it('reconnects by removing only the recorded previous Flashback command', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fb-hook-migrate-'))
  try {
    await mkdir(join(root, '.codex'))
    await writeFile(join(root, '.codex', 'hooks.json'), JSON.stringify({
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'old-flashback' }, { type: 'command', command: 'other' }] }] }
    }))
    const plan = await planCodexHooks(root, 'new-flashback', false, 'codex', 'old-flashback')
    const stop = JSON.parse(plan.after.toString()).hooks.Stop.flatMap((g: { hooks: Array<{ command: string }> }) => g.hooks.map(h => h.command))
    expect(stop).toEqual(['other', 'new-flashback'])
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('backs up a preview, preserves other hooks, rejects changes and disconnects only its own entries', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fb-config-'))
  try {
    await mkdir(join(root, '.codex'))
    const path = join(root, '.codex', 'hooks.json')
    const original = { description: 'user', hooks: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: 'user-command' }] }] } }
    await writeFile(path, JSON.stringify(original))
    const plan = await planCodexHooks(root, 'flashback-command')
    expect(JSON.parse(plan.before!.toString())).toEqual(original)
    await writeFile(path, JSON.stringify({ ...original, description: 'changed' }))
    await expect(applyCodexHooks(root, plan)).rejects.toThrow()
    const fresh = await planCodexHooks(root, 'flashback-command')
    await applyCodexHooks(root, fresh)
    const disconnected = await planCodexHooks(root, 'flashback-command', true)
    await applyCodexHooks(root, disconnected)
    const result = JSON.parse(await readFile(path, 'utf8'))
    expect(result.description).toBe('changed')
    expect(result.hooks.PreToolUse).toEqual(original.hooks.PreToolUse)
    expect(result.hooks.PostToolUse).toBeUndefined()
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('preserves Claude local settings and removes only Flashback hooks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fb-claude-config-'))
  try {
    await mkdir(join(root, '.claude'))
    const path = join(root, '.claude', 'settings.local.json')
    await writeFile(path, JSON.stringify({ permissions: { allow: ['Read'] }, hooks: { Stop: [{ hooks: [{ type: 'command', command: 'user-hook' }] }] } }))
    const plan = await planCodexHooks(root, 'fb-hook', false, 'claude')
    await applyCodexHooks(root, plan)
    await applyCodexHooks(root, await planCodexHooks(root, 'fb-hook', true, 'claude'))
    const result = JSON.parse(await readFile(path, 'utf8'))
    expect(result.permissions.allow).toEqual(['Read'])
    expect(result.hooks.Stop).toEqual([{ hooks: [{ type: 'command', command: 'user-hook' }] }])
  } finally { await rm(root, { recursive: true, force: true }) }
})
