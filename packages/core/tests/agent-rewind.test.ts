import { it, expect } from 'vitest'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { processAgentEvent } from '../src/agent/process-event'
import { previewAgentRestore, confirmAgentRestore, resolveAgentRestore } from '../src/agent/rewind'
import { previewUndo, applyUndo } from '../src/restore/undo'
import { normalizeCodex } from '../../adapters/src/codex'
import { defaultPolicy, writeStoragePolicy } from '../src/storage/storage-policy'

it('previews and safely rewinds a complete turn or session, then supports undo and redo', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fb-rewind-')), project = join(root, 'project'), store = join(root, 'store'), key = randomBytes(32)
  try {
    await mkdir(project); await mkdir(store); await writeFile(join(project, 'a'), 'before')
    const send = async (name: string, extra = {}) => processAgentEvent(project, store, key,
      normalizeCodex({ hook_event_name: name, session_id: 's', turn_id: 't', cwd: project, ...extra }, 'p', undefined, project)!)
    await send('SessionStart'); await send('UserPromptSubmit')
    const action = { tool_name: 'apply_patch', tool_use_id: 'a1', tool_input: { command: '*** Begin Patch\n*** Update File: a\n*** End Patch' } }
    await send('PreToolUse', action); await writeFile(join(project, 'a'), 'after'); await send('PostToolUse', action)
    await send('Stop'); await send('SessionEnd')
    expect((await resolveAgentRestore(project, store, key, { kind: 'session', id: 's' })).kind).toBe('checkpoint')
    const selection = { kind: 'turn' as const, id: 't' }
    const preview = await previewAgentRestore(project, store, key, selection)
    expect(preview.operations.some(op => op.path === 'a' && op.action === 'overwrite')).toBe(true)
    await writeFile(join(project, 'a'), 'later edit')
    await expect(confirmAgentRestore(project, store, key, selection, preview)).rejects.toThrow()
    await writeFile(join(project, 'a'), 'after')
    expect((await confirmAgentRestore(project, store, key, selection, preview)).state).toBe('completed')
    expect(await readFile(join(project, 'a'), 'utf8')).toBe('before')
    expect((await applyUndo(project, store, key, await previewUndo(project, store, key), true)).state).toBe('completed')
    expect(await readFile(join(project, 'a'), 'utf8')).toBe('after')
    expect((await applyUndo(project, store, key, await previewUndo(project, store, key), true)).state).toBe('completed')
    expect(await readFile(join(project, 'a'), 'utf8')).toBe('before')
  } finally { key.fill(0); await rm(root, { recursive: true, force: true }) }
})

it('rejects incomplete history and resolves time to the latest checkpoint at or before it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fb-rewind-')), project = join(root, 'project'), store = join(root, 'store'), key = randomBytes(32)
  try {
    await mkdir(project); await mkdir(store); await writeFile(join(project, 'a'), 'a')
    const event = (name: string, extra = {}) => normalizeCodex({ hook_event_name: name, session_id: 's', turn_id: 't', cwd: project, ...extra }, 'p', undefined, project)!
    await processAgentEvent(project, store, key, event('UserPromptSubmit'))
    await processAgentEvent(project, store, key, event('PreToolUse', { tool_name: 'Bash', tool_use_id: 'a' }))
    await processAgentEvent(project, store, key, event('Stop'))
    await expect(previewAgentRestore(project, store, key, { kind: 'turn', id: 't' })).rejects.toThrow()
    const result = await previewAgentRestore(project, store, key, { kind: 'time', at: '2099-01-01T00:00:00Z' })
    expect(result.checkpoint).toBeTruthy()
  } finally { key.fill(0); await rm(root, { recursive: true, force: true }) }
})

it('rewinds recorded turns and sessions without changing excluded files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fb-policy-rewind-')), project = join(root, 'project'), store = join(root, 'store'), key = randomBytes(32)
  try {
    await mkdir(project); await mkdir(store)
    await writeFile(join(project, 'a'), 'before')
    await writeFile(join(project, 'private'), 'keep')
    await writeStoragePolicy(store, key, { ...defaultPolicy(), exclusions: ['private'] })
    const send = async (name: string, extra = {}) => processAgentEvent(project, store, key,
      normalizeCodex({ hook_event_name: name, session_id: 's', turn_id: 't', cwd: project, ...extra }, 'p', undefined, project)!)
    await send('SessionStart'); await send('UserPromptSubmit')
    const action = { tool_name: 'apply_patch', tool_use_id: 'a1', tool_input: { command: '*** Begin Patch\n*** Update File: a\n*** End Patch' } }
    await send('PreToolUse', action); await writeFile(join(project, 'a'), 'after'); await send('PostToolUse', action)
    await send('Stop'); await send('SessionEnd')
    const selection = { kind: 'session' as const, id: 's' }
    const preview = await previewAgentRestore(project, store, key, selection)
    expect(preview.operations.map(op => op.path)).not.toContain('private')
    expect((await confirmAgentRestore(project, store, key, selection, preview)).state).toBe('completed')
    expect(await readFile(join(project, 'a'), 'utf8')).toBe('before')
    expect(await readFile(join(project, 'private'), 'utf8')).toBe('keep')
  } finally { key.fill(0); await rm(root, { recursive: true, force: true }) }
})
