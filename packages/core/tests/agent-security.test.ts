import { it, expect } from 'vitest'
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { processAgentEvent } from '../src/agent/process-event'
import { readAgentHistory } from '../src/agent/history'
import { CheckpointIndex } from '../src/storage/checkpoint-index'
import { normalizeCodex } from '../../adapters/src/codex'

for (const code of ['ENOSPC', 'EACCES']) it('keeps older checkpoints and marks the turn incomplete on ' + code, async () => {
  const root = await mkdtemp(join(tmpdir(), 'fb-agent-fail-')), project = join(root, 'project'), store = join(root, 'store'), key = randomBytes(32)
  try {
    await mkdir(project); await mkdir(store); await writeFile(join(project, 'a'), 'private-before')
    const event = (name: string, extra = {}) => normalizeCodex({ hook_event_name: name, session_id: 's', turn_id: 't', cwd: project, ...extra }, 'p', undefined, project)!
    await processAgentEvent(project, store, key, event('UserPromptSubmit'))
    const before = await (await CheckpointIndex.open(join(store, 'index'), key)).list()
    const action = { tool_name: 'apply_patch', tool_use_id: 'a', tool_input: { command: '*** Begin Patch\n*** Update File: a\n*** End Patch' } }
    const failedEvent = event('PreToolUse', action)
    const failed = await processAgentEvent(project, store, key, failedEvent, Infinity, {
      beforeCapture: async () => { throw Object.assign(new Error('private-error-marker'), { code }) }
    })
    expect(failed).toBe(false)
    expect(await processAgentEvent(project, store, key, failedEvent)).toBe(false)
    const after = await (await CheckpointIndex.open(join(store, 'index'), key)).list()
    expect(after).toEqual(before)
    expect((await readAgentHistory(store, key)).sessions[0].turns[0].status).toBe('incomplete')
    expect((await readFile(join(store, 'agent-history.enc'))).includes(Buffer.from('private-error-marker'))).toBe(false)
    await expect(readAgentHistory(store, randomBytes(32))).rejects.toThrow()
  } finally { key.fill(0); await rm(root, { recursive: true, force: true }) }
})

it.skipIf(process.platform !== 'win32')('never captures a junction target or Git metadata', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fb-agent-links-')), project = join(root, 'project'), store = join(root, 'store'), outside = join(root, 'outside'), key = randomBytes(32)
  try {
    await mkdir(project); await mkdir(store); await mkdir(outside); await mkdir(join(project, '.git'))
    await writeFile(join(outside, 'secret'), 'outside-private-marker')
    await writeFile(join(project, '.git', 'config'), 'git-private-marker')
    await symlink(outside, join(project, 'linked'), 'junction')
    const event = normalizeCodex({ hook_event_name: 'UserPromptSubmit', session_id: 's', turn_id: 't', cwd: project }, 'p', undefined, project)!
    await processAgentEvent(project, store, key, event)
    const entry = (await (await CheckpointIndex.open(join(store, 'index'), key)).list()).at(-1)!
    expect(Object.keys(entry.files)).toEqual([])
    expect(entry.skipped?.some(x => x.path === 'linked')).toBe(true)
    expect(entry.skipped?.some(x => x.path === '.git')).toBe(true)
    expect(await readFile(join(project, '.git', 'config'), 'utf8')).toBe('git-private-marker')
  } finally { key.fill(0); await rm(root, { recursive: true, force: true, maxRetries: 5 }) }
})
