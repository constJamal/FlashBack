import { it, expect } from 'vitest'
import { mkdtemp, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { watchProject } from '../src/capture/watcher'
import { reconcileCapture } from '../src/capture/reconcile'
import { captureUnknownChanges } from '../src/agent/unknown-changes'
import { processAgentEvent } from '../src/agent/process-event'
import { readAgentHistory, historyUsesCheckpoint } from '../src/agent/history'
import { normalizeCodex } from '../../adapters/src/codex'

it('groups notifications and falls back to full reconciliation on overflow', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fb-watch-'))
  const batches: Array<string[] | null> = []
  const monitor = watchProject(root, async paths => { batches.push(paths); return true }, { debounceMs: 60000, reconcileMs: 60000 })
  try {
    monitor.notify('a.txt'); monitor.notify('a.txt'); monitor.notify('b.txt')
    await monitor.flush(true)
    expect(batches[0]).toEqual(expect.arrayContaining(['a.txt', 'b.txt']))
    monitor.notify(null); await monitor.flush(true)
    expect(batches.at(-1)).toBeNull()
    await monitor.flush(true, true); expect(batches.at(-1)).toBeNull()
  } finally { await monitor.close(); await rm(root, { recursive: true, force: true }) }
})

it('records unobserved renames as unknown and disables turn rewind conservatively', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fb-unknown-')), project = join(root, 'project'), store = join(root, 'store'), key = randomBytes(32)
  try {
    await mkdir(project); await mkdir(store); await writeFile(join(project, 'old'), 'content')
    const event = (name: string, extra = {}) => normalizeCodex({ hook_event_name: name, session_id: 's', turn_id: 't', cwd: project, ...extra }, 'p', undefined, project)!
    await processAgentEvent(project, store, key, event('UserPromptSubmit'))
    const action = { tool_name: 'apply_patch', tool_use_id: 'a', tool_input: { command: '*** Begin Patch\n*** Update File: old\n*** End Patch' } }
    await processAgentEvent(project, store, key, event('PreToolUse', action))
    expect(await captureUnknownChanges(project, store, key, null)).toBe(false)
    await processAgentEvent(project, store, key, event('PostToolUse', action))
    await rename(join(project, 'old'), join(project, 'new'))
    await captureUnknownChanges(project, store, key, null, true)
    await processAgentEvent(project, store, key, event('Stop'))
    const history = await readAgentHistory(store, key)
    expect(history.sessions[0].turns[0].status).toBe('incomplete')
    expect(history.unknown?.[0].files.sort()).toEqual(['new', 'old'])
    expect(historyUsesCheckpoint(history, history.unknown![0].checkpoint)).toBe(true)
    const count = history.unknown!.length
    await captureUnknownChanges(project, store, key, null, true)
    expect((await readAgentHistory(store, key)).unknown).toHaveLength(count)
  } finally { key.fill(0); await rm(root, { recursive: true, force: true }) }
})

it('does not turn directory notifications into unattributed changes after a verified edit', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fb-directory-hints-')), project = join(root, 'project'), store = join(root, 'store'), key = randomBytes(32)
  try {
    await mkdir(project); await mkdir(store)
    for (const dir of ['.codex', 'outputs', 'work']) await mkdir(join(project, dir))
    await writeFile(join(project, '.codex', 'hooks.json'), '{}')
    await writeFile(join(project, 'sample.txt'), 'before')
    const send = async (name: string, extra = {}) => processAgentEvent(project, store, key,
      normalizeCodex({ hook_event_name: name, session_id: 's', turn_id: 't', cwd: project, ...extra }, 'p', undefined, project)!)
    const action = { tool_name: 'apply_patch', tool_use_id: 'a', tool_input: { command: '*** Begin Patch\n*** Update File: sample.txt\n*** End Patch' } }
    expect(await send('UserPromptSubmit')).toBe(true)
    expect(await send('PreToolUse', action)).toBe(true)
    await writeFile(join(project, 'sample.txt'), 'after')
    expect(await send('PostToolUse', action)).toBe(true)
    expect(await captureUnknownChanges(project, store, key, ['.codex', 'outputs', 'work'])).toBe(true)
    expect(await send('Stop')).toBe(true)
    const history = await readAgentHistory(store, key)
    expect(history.sessions[0].turns[0].status).toBe('complete')
    expect(history.unknown ?? []).toHaveLength(0)
  } finally { key.fill(0); await rm(root, { recursive: true, force: true }) }
})

it('still detects unobserved file changes inside a notified directory', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fb-directory-change-')), project = join(root, 'project'), store = join(root, 'store'), key = randomBytes(32)
  try {
    await mkdir(project); await mkdir(store); await mkdir(join(project, 'work'))
    await writeFile(join(project, 'work', 'file.txt'), 'before')
    await reconcileCapture(project, store, key)
    await writeFile(join(project, 'work', 'file.txt'), 'after')
    expect(await captureUnknownChanges(project, store, key, ['work'])).toBe(true)
    expect((await readAgentHistory(store, key)).unknown?.at(-1)?.files).toContain('work/file.txt')
  } finally { key.fill(0); await rm(root, { recursive: true, force: true }) }
})
