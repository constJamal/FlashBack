import { expect, it } from 'vitest'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { processAgentEvent } from '../src/agent/process-event'
import { normalizeCodex } from '../../adapters/src/codex'
import { previewSelective } from '../src/selective/preview'

it('requires explicit conflict choices and never writes during preview', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fb-selective-preview-')), project = join(root, 'project'), store = join(root, 'store'), key = randomBytes(32)
  try {
    await mkdir(project); await mkdir(store); await writeFile(join(project, 'a.txt'), 'before\n')
    const send = (name: string, extra = {}) => processAgentEvent(project, store, key,
      normalizeCodex({ hook_event_name: name, session_id: 's', turn_id: 't', cwd: project, ...extra }, 'p', undefined, project)!)
    const action = { tool_name: 'apply_patch', tool_use_id: 'a1', tool_input: { command: '*** Begin Patch\n*** Update File: a.txt\n*** End Patch' } }
    await send('SessionStart'); await send('UserPromptSubmit'); await send('PreToolUse', action)
    await writeFile(join(project, 'a.txt'), 'after\n'); await send('PostToolUse', action); await send('Stop')
    await writeFile(join(project, 'a.txt'), 'later\n')
    const p = await previewSelective(project, store, key, 't')
    expect(p.rows[0].state).toBe('conflict')
    expect(p.warning).toContain('dependencies')
    expect((await previewSelective(project, store, key, 't', [{ path: 'a.txt', choice: 'keep' }])).rows[0].state).toBe('kept')
    const earlier = await previewSelective(project, store, key, 't', [{ path: 'a.txt', choice: 'before' }])
    expect(earlier.rows[0].target?.toString()).toBe('before\n')
    expect(earlier.rows[0].currentText).toBe('later\n')
    expect((await previewSelective(project, store, key, 't', [{ path: 'a.txt', choice: 'text', text: 'resolved\n' }])).rows[0].target?.toString()).toBe('resolved\n')
    await expect(previewSelective(project, store, key, 't', [{ path: 'a.txt', choice: 'text', text: '<<<<<<< ours\n' }])).rejects.toThrow()
    await expect(previewSelective(project, store, key, 't', [{ path: 'other', choice: 'keep' }])).rejects.toThrow()
    expect(await readFile(join(project, 'a.txt'), 'utf8')).toBe('later\n')
  } finally { key.fill(0); await rm(root, { recursive: true, force: true }) }
})
