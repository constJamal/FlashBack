import { it, expect } from 'vitest'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { processAgentEvent } from '../src/agent/process-event'
import { readAgentHistory } from '../src/agent/history'
import { CheckpointIndex } from '../src/storage/checkpoint-index'
import { EncryptedVault } from '../src/storage/encrypted-vault'
import { normalizeCodex } from '../../adapters/src/codex'

it('durably links verified before and after bytes to the turn and reopens them', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fb-agent-')), project = join(root, 'project'), store = join(root, 'store'), key = randomBytes(32)
  try {
    await mkdir(project); await mkdir(store); await writeFile(join(project, 'sample.txt'), 'private before')
    const send = async (name: string, extra = {}) => {
      const event = normalizeCodex({ hook_event_name: name, session_id: 'session', turn_id: 'turn', cwd: project, ...extra }, 'project', undefined, project)!
      return processAgentEvent(project, store, key, event)
    }
    expect(await send('SessionStart')).toBe(true)
    expect(await send('UserPromptSubmit')).toBe(true)
    const action = { tool_name: 'apply_patch', tool_use_id: 'action', tool_input: { command: '*** Begin Patch\n*** Update File: sample.txt\n*** End Patch' } }
    expect(await send('PreToolUse', action)).toBe(true)
    await writeFile(join(project, 'sample.txt'), 'private after')
    expect(await send('PostToolUse', action)).toBe(true)
    expect(await send('Stop')).toBe(true)
    const history = await readAgentHistory(store, key)
    const turn = history.sessions[0].turns[0]
    expect(turn.status).toBe('complete')
    const entries = await (await CheckpointIndex.open(join(store, 'index'), key)).list()
    const vault = await EncryptedVault.open(join(store, 'blobs'), key)
    const bytes = async (id: string) => (await vault.get(entries.find(e => e.id === id)!.files['sample.txt'])).toString()
    expect(await bytes(turn.actions[0].before!)).toBe('private before')
    expect(await bytes(turn.actions[0].after!)).toBe('private after')
    expect(entries.filter(e => e.groupId === 'turn').every(e => e.pinned)).toBe(true)
    expect((await readFile(join(store, 'agent-history.enc'))).includes(Buffer.from('session'))).toBe(false)
  } finally { key.fill(0); await rm(root, { recursive: true, force: true }) }
})

it('marks unsupported actions and expired capture incomplete without inventing before state', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fb-agent-')), project = join(root, 'project'), store = join(root, 'store'), key = randomBytes(32)
  try {
    await mkdir(project); await mkdir(store); await writeFile(join(project, 'a'), 'a')
    const event = (name: string, extra = {}) => normalizeCodex({ hook_event_name: name, session_id: 's', turn_id: 't', cwd: project, ...extra }, 'p', undefined, project)!
    await processAgentEvent(project, store, key, event('UserPromptSubmit'))
    const action = { tool_name: 'Bash', tool_use_id: 'a', tool_input: { command: 'private command' } }
    expect(await processAgentEvent(project, store, key, event('PreToolUse', action))).toBe(false)
    expect(await processAgentEvent(project, store, key, event('PostToolUse', action))).toBe(false)
    expect(await processAgentEvent(project, store, key, event('Stop'), 0)).toBe(false)
    const turn = (await readAgentHistory(store, key)).sessions[0].turns[0]
    expect(turn.status).toBe('incomplete'); expect(turn.actions[0].before).toBeNull()
    expect(await readFile(join(store, 'agent-history.enc'), 'utf8')).not.toContain('private command')
  } finally { key.fill(0); await rm(root, { recursive: true, force: true }) }
})
