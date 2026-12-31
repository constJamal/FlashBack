import { expect, it } from 'vitest'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { processAgentEvent } from '../src/agent/process-event'
import { normalizeCodex } from '../../adapters/src/codex'
import { previewSelective } from '../src/selective/preview'
import { confirmSelective } from '../src/selective/execute'
import { previewUndo, applyUndo } from '../src/restore/undo'
import { recoverRestore } from '../src/restore/transaction'

it.each(['none', 'interrupted-write', 'disk-full', 'permission-denied'] as const)('protects selective writes and recovery (%s)', async failure => {
  const root = await mkdtemp(join(tmpdir(), 'fb-selective-exec-')), project = join(root, 'project'), store = join(root, 'store'), key = randomBytes(32)
  try {
    await mkdir(project); await mkdir(store)
    const file = join(project, 'a.txt')
    await writeFile(file, 'before\nanchor\n')
    const send = (name: string, extra = {}) => processAgentEvent(project, store, key,
      normalizeCodex({ hook_event_name: name, session_id: 's', turn_id: 't', cwd: project, ...extra }, 'p', undefined, project)!)
    const action = { tool_name: 'apply_patch', tool_use_id: 'a1', tool_input: { command: '*** Begin Patch\n*** Update File: a.txt\n*** End Patch' } }
    await send('SessionStart'); await send('UserPromptSubmit'); await send('PreToolUse', action)
    await writeFile(file, 'after\nanchor\n'); await send('PostToolUse', action); await send('Stop')
    await writeFile(file, 'after\nanchor\nlater\n')
    const plan = await previewSelective(project, store, key, 't')
    await expect(confirmSelective(project, store, key, plan, [], false)).rejects.toThrow('Confirmation')
    await writeFile(file, 'stale')
    await expect(confirmSelective(project, store, key, plan, [], true)).rejects.toThrow('Files changed')
    await writeFile(file, 'after\nanchor\nlater\n')
    const result = await confirmSelective(project, store, key, plan, [], true, async point => {
      if (failure === 'interrupted-write' && point === 'afterWrite') throw new Error('injected interruption')
      if (failure === 'disk-full' && point === 'afterTemporary') throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
      if (failure === 'permission-denied' && point === 'afterJournal') throw Object.assign(new Error('access denied'), { code: 'EACCES' })
    })
    if (failure !== 'none') {
      expect(result.state).toBe('recovery-required')
      expect((await recoverRestore(project, store, key)).state).toBe('completed')
      expect(await readFile(file, 'utf8')).toBe('after\nanchor\nlater\n')
    } else {
      expect(result.state).toBe('completed')
      expect(await readFile(file, 'utf8')).toBe('before\nanchor\nlater\n')
      expect((await applyUndo(project, store, key, await previewUndo(project, store, key), true)).state).toBe('completed')
      expect(await readFile(file, 'utf8')).toBe('after\nanchor\nlater\n')
      await applyUndo(project, store, key, await previewUndo(project, store, key), true)
      expect(await readFile(file, 'utf8')).toBe('before\nanchor\nlater\n')
    }
  } finally { key.fill(0); await rm(root, { recursive: true, force: true }) }
})
