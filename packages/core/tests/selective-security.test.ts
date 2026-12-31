import { expect, it } from 'vitest'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { processAgentEvent } from '../src/agent/process-event'
import { normalizeCodex } from '../../adapters/src/codex'
import { previewSelective } from '../src/selective/preview'
import { planSelectiveTurn } from '../src/selective/plan'
import { writeStoragePolicy, defaultPolicy } from '../src/storage/storage-policy'

it('fails closed for wrong keys, corrupt blobs and newly excluded paths', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fb-selective-security-')), project = join(root, 'project'), store = join(root, 'store'), key = randomBytes(32)
  try {
    await mkdir(project); await mkdir(store); await writeFile(join(project, 'a.txt'), 'before')
    const send = (name: string, extra = {}) => processAgentEvent(project, store, key,
      normalizeCodex({ hook_event_name: name, session_id: 's', turn_id: 't', cwd: project, ...extra }, 'p', undefined, project)!)
    const action = { tool_name: 'apply_patch', tool_use_id: 'a1', tool_input: { command: '*** Begin Patch\n*** Update File: a.txt\n*** End Patch' } }
    await send('SessionStart'); await send('UserPromptSubmit'); await send('PreToolUse', action)
    await writeFile(join(project, 'a.txt'), 'after'); await send('PostToolUse', action); await send('Stop')
    await expect(previewSelective(project, store, randomBytes(32), 't')).rejects.toThrow()
    await expect(previewSelective(project, store, key, '../escape')).rejects.toThrow()
    const plan = await planSelectiveTurn(project, store, key, 't')
    await writeStoragePolicy(store, key, { ...defaultPolicy(), exclusions: ['a.txt'] })
    expect((await previewSelective(project, store, key, 't')).rows[0].state).toBe('conflict')
    await writeStoragePolicy(store, key, defaultPolicy())
    await writeFile(join(store, 'blobs', plan.files[0].before!), Buffer.from('corrupt'))
    await expect(previewSelective(project, store, key, 't')).rejects.toThrow()
    expect(await readFile(join(project, 'a.txt'), 'utf8')).toBe('after')
  } finally { key.fill(0); await rm(root, { recursive: true, force: true }) }
})
