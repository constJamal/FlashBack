import { expect, it } from 'vitest'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { processAgentEvent } from '../src/agent/process-event'
import { normalizeCodex } from '../../adapters/src/codex'
import { applyKeepBoth, makeKeepCandidate, planKeepBoth, searchKeepBoth, type KeepPlan } from '../src/protection/keep-both'
import { inversePieces } from '../src/selective/merge'
import { previewUndo, applyUndo } from '../src/restore/undo'

it('uses the labelled whole-turn fallback for dependent changes and leaves no candidate when none passes', async () => {
  const base = Buffer.from('broken\nanchor\nnew feature\n')
  const before = Buffer.from('old\nanchor\nold feature\n')
  const plan: KeepPlan = { turn: 't', fingerprint: 'test',
    files: [{ path: 'a.txt', base, before, current: base, count: 2 }],
    pieces: [{ file: 0, part: 0 }, { file: 0, part: 1 }] }
  const seen: boolean[] = []
  const dependent = await searchKeepBoth(plan, async candidate => {
    seen.push(candidate.wholeTurn)
    return candidate.changes[0].target?.equals(before) ? 'pass' : 'fail'
  })
  expect(seen).toEqual([false, false, true])
  expect(dependent.candidate?.wholeTurn).toBe(true)
  const impossible = await searchKeepBoth(plan, async () => 'fail')
  expect(impossible.candidate).toBeNull()
  expect(base.toString()).toBe('broken\nanchor\nnew feature\n')
})

it('splits exact inverse edits and preserves line endings', () => {
  const base = Buffer.from('A\r\nanchor\r\nB\r\n'), before = Buffer.from('a\r\nanchor\r\nb\r\n')
  expect(inversePieces(base, before, [])?.count).toBe(2)
  expect(inversePieces(base, before, [0])?.bytes).toEqual(Buffer.from('a\r\nanchor\r\nB\r\n'))
  expect(inversePieces(base, before, [1])?.bytes).toEqual(Buffer.from('A\r\nanchor\r\nb\r\n'))
})
it('searches smallest changes first, labels fallback, and applies only after confirmation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fb-keep-both-')), project = join(root, 'project'), store = join(root, 'store'), key = randomBytes(32)
  try {
    await mkdir(project); await mkdir(store)
    const file = join(project, 'a.txt')
    await writeFile(file, 'old\nanchor\nold feature\n')
    const send = (name: string, extra = {}) => processAgentEvent(project, store, key,
      normalizeCodex({ hook_event_name: name, session_id: 's', turn_id: 't', cwd: project, ...extra }, 'p', undefined, project)!)
    const action = { tool_name: 'apply_patch', tool_use_id: 'a', tool_input: { command: '*** Begin Patch\n*** Update File: a.txt\n*** End Patch' } }
    await send('SessionStart'); await send('UserPromptSubmit'); await send('PreToolUse', action)
    await writeFile(file, 'broken\nanchor\nnew feature\n')
    await send('PostToolUse', action); await send('Stop')
    const plan = await planKeepBoth(project, store, key, 't')
    expect(plan.pieces.length).toBe(2)
    const seen: string[] = []
    const found = await searchKeepBoth(plan, async c => {
      const text = c.changes[0].target!.toString()
      seen.push(text)
      return text === 'old\nanchor\nnew feature\n' ? 'pass' : 'fail'
    })
    expect(found.candidate?.wholeTurn).toBe(false)
    expect(seen).toEqual(['old\nanchor\nnew feature\n'])
    expect(await readFile(file, 'utf8')).toBe('broken\nanchor\nnew feature\n')
    const fallback = await searchKeepBoth(plan, async c => c.wholeTurn ? 'pass' : 'fail')
    expect(fallback.candidate?.wholeTurn).toBe(true)
    expect((await searchKeepBoth(plan, async () => 'fail')).candidate).toBeNull()
    expect(makeKeepCandidate(plan, [999])).toBeNull()
    await expect(applyKeepBoth(project, store, key, plan, found.candidate!, false)).rejects.toThrow('Confirmation')
    await writeFile(file, 'stale')
    await expect(applyKeepBoth(project, store, key, plan, found.candidate!, true)).rejects.toThrow('Files changed')
    await writeFile(file, 'broken\nanchor\nnew feature\n')
    expect((await applyKeepBoth(project, store, key, plan, found.candidate!, true)).state).toBe('completed')
    expect(await readFile(file, 'utf8')).toBe('old\nanchor\nnew feature\n')
    await applyUndo(project, store, key, await previewUndo(project, store, key), true)
    expect(await readFile(file, 'utf8')).toBe('broken\nanchor\nnew feature\n')
  } finally { key.fill(0); await rm(root, { recursive: true, force: true }) }
})
