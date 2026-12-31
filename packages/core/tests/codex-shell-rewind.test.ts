import { it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizeCodex } from '../../adapters/src/codex'
import { processAgentEvent } from '../src/agent/process-event'
import { readAgentHistory } from '../src/agent/history'
import { previewAgentRestore, confirmAgentRestore } from '../src/agent/rewind'
import { CheckpointIndex } from '../src/storage/checkpoint-index'
import { EncryptedVault } from '../src/storage/encrypted-vault'

it.skipIf(process.platform !== 'win32')('captures literal PowerShell read and edit boundaries and rewinds the verified turn', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fb-codex-shell-')), project = join(root, 'project'), store = join(root, 'store'), key = randomBytes(32)
  try {
    await mkdir(project); await mkdir(store); await writeFile(join(project, 'sample.txt'), 'before')
    const send = (name: string, extra = {}) => processAgentEvent(project, store, key,
      normalizeCodex({ hook_event_name: name, session_id: 's', turn_id: 't', cwd: project, ...extra }, 'p', undefined, project)!)
    const shell = (command: string) => execFileSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { cwd: project, encoding: 'utf8', timeout: 10000 })
    await send('SessionStart'); expect(await send('UserPromptSubmit')).toBe(true)
    const read = { tool_name: 'Bash', tool_use_id: 'read', tool_input: { command: 'Get-Content -LiteralPath sample.txt' } }
    expect(await send('PreToolUse', read)).toBe(true)
    expect(shell(read.tool_input.command).trim()).toBe('before')
    expect(await send('PostToolUse', read)).toBe(true)
    const edit = { tool_name: 'Bash', tool_use_id: 'edit', tool_input: { command: "Set-Content -LiteralPath sample.txt -Value 'after' -NoNewline" } }
    expect(await send('PreToolUse', edit)).toBe(true)
    shell(edit.tool_input.command)
    expect(await send('PostToolUse', edit)).toBe(true)
    expect(await send('Stop')).toBe(true)
    const turn = (await readAgentHistory(store, key)).sessions[0].turns[0]
    expect(turn.status).toBe('complete')
    const entries = await (await CheckpointIndex.open(join(store, 'index'), key)).list()
    const vault = await EncryptedVault.open(join(store, 'blobs'), key)
    const bytes = async (id: string) => (await vault.get(entries.find(e => e.id === id)!.files['sample.txt'])).toString()
    expect(await bytes(turn.actions[1].before!)).toBe('before')
    expect(await bytes(turn.actions[1].after!)).toBe('after')
    const selection = { kind: 'turn' as const, id: 't' }
    const preview = await previewAgentRestore(project, store, key, selection)
    expect((await confirmAgentRestore(project, store, key, selection, preview)).state).toBe('completed')
    expect(await readFile(join(project, 'sample.txt'), 'utf8')).toBe('before')
  } finally { key.fill(0); await rm(root, { recursive: true, force: true }) }
})

it.skipIf(process.platform !== 'win32')('never extracts paths from compound, dynamic, external or Git shell commands', () => {
  const root = join(tmpdir(), 'fb-scope')
  for (const command of [
    "Set-Content -LiteralPath sample.txt -Value 'x'; Remove-Item other.txt",
    'Get-Content -LiteralPath $env:HOME', 'Get-Content -LiteralPath ../outside.txt',
    "Set-Content -LiteralPath '.git/config' -Value 'x'", 'Get-Content -LiteralPath *.txt',
    "Set-Content -LiteralPath sample.txt -Value 'x'\nGet-Content other.txt", 'powershell -Command Get-Content sample.txt'
  ]) {
    const event = normalizeCodex({ hook_event_name: 'PreToolUse', session_id: 's', turn_id: 't', tool_use_id: 'a', cwd: root,
      tool_name: 'Bash', tool_input: { command } }, 'p', undefined, root)!
    expect(event.paths, command).toBeUndefined()
  }
})
