import { expect, it } from 'vitest'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { processAgentEvent } from '../src/agent/process-event'
import { normalizeCodex } from '../../adapters/src/codex'
import { planSelectiveTurn } from '../src/selective/plan'
import { readAgentHistory, writeAgentHistory } from '../src/agent/history'

it('plans only the attributed turn paths without changing current files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fb-selective-')), project = join(root, 'project'), store = join(root, 'store'), key = randomBytes(32)
  try {
    await mkdir(project); await mkdir(store)
    await writeFile(join(project, 'a.txt'), 'before\n')
    await writeFile(join(project, 'untouched.txt'), 'untouched')
    const send = (name: string, extra = {}) => processAgentEvent(project, store, key,
      normalizeCodex({ hook_event_name: name, session_id: 's', turn_id: 't', cwd: project, ...extra }, 'p', undefined, project)!)
    const action = { tool_name: 'apply_patch', tool_use_id: 'a1', tool_input: { command: '*** Begin Patch\n*** Update File: a.txt\n*** End Patch' } }
    await send('SessionStart'); await send('UserPromptSubmit'); await send('PreToolUse', action)
    await writeFile(join(project, 'a.txt'), 'after\n')
    await send('PostToolUse', action); await send('Stop')
    await writeFile(join(project, 'a.txt'), 'after\nlater\n')
    const plan = await planSelectiveTurn(project, store, key, 't')
    expect(plan.files.map(f => f.path)).toEqual(['a.txt'])
    expect(plan.files[0].current?.toString()).toBe('after\nlater\n')
    expect(plan.files[0].comparison).toBe('conflict')
    expect(plan.files[0].before).not.toBe(plan.files[0].after)
    expect(await readFile(join(project, 'a.txt'), 'utf8')).toBe('after\nlater\n')
    expect(await readFile(join(project, 'untouched.txt'), 'utf8')).toBe('untouched')
    const history = await readAgentHistory(store, key)
    history.sessions[0].turns[0].status = 'incomplete'
    await writeAgentHistory(store, key, history)
    await expect(planSelectiveTurn(project, store, key, 't')).rejects.toThrow('incomplete')
  } finally { key.fill(0); await rm(root, { recursive: true, force: true }) }
})
