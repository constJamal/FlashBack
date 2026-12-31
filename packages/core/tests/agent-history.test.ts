import { expect, it } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import type { HookEvent } from '../../adapters/src/contracts'
import { applyAgentEvent, interruptOpenTurns, readAgentHistory, writeAgentHistory } from '../src/agent/history'
import { normalizeCodex } from '../../adapters/src/codex'
import { normalizeClaude } from '../../adapters/src/claude'

it('stores available prompt context only in encrypted history', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-prompt-')), key = randomBytes(32)
  try {
    const h = await readAgentHistory(root, key)
    for (const [source, normalize] of [['codex', normalizeCodex], ['claude', normalizeClaude]] as const) {
      const e = normalize({ hook_event_name: 'UserPromptSubmit', session_id: source, turn_id: 'turn',
        cwd: root, prompt: 'private prompt marker' }, 'project')!
      applyAgentEvent(h, { ...e, turnId: 'turn' }, { checkpoint: randomUUID(), verified: true })
    }
    await writeAgentHistory(root, key, h)
    expect((await readFile(join(root, 'agent-history.enc'))).includes(Buffer.from('private prompt marker'))).toBe(false)
    expect((await readAgentHistory(root, key)).sessions.map(s => s.turns[0].prompt)).toEqual(['private prompt marker', 'private prompt marker'])
  } finally { key.fill(0); await rm(root, { recursive: true, force: true }) }
})

const event = (type: HookEvent['type'], id: string, session = 's1', turn = 't1', action?: string): HookEvent => ({
  version: 1, source: 'codex', projectId: 'p1', eventId: id, sessionId: session, type, cwd: process.cwd(),
  ...(!type.startsWith('session.') ? { turnId: turn } : {}), ...(action ? { actionId: action } : {})
})
it('persists encrypted linked turns, rejects tampering and preserves incomplete overlaps', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-agent-history-')), key = randomBytes(32), cp = randomUUID()
  try {
    const history = await readAgentHistory(root, key)
    const proof = { checkpoint: cp, verified: true }
    for (const e of [event('session.started','s'), event('prompt.started','p'), event('action.before','b','s1','t1','a'),
      event('action.after','a','s1','t1','a'), event('turn.ended','end')]) applyAgentEvent(history, e, proof)
    expect(history.sessions[0].turns[0]).toMatchObject({ status: 'complete', before: cp, after: cp })
    expect(applyAgentEvent(history, event('turn.ended','end'), proof)).toBe(false)
    expect(() => applyAgentEvent(history, event('turn.interrupted','end'), proof)).toThrow('Conflicting')
    applyAgentEvent(history, event('prompt.started','p2','s1','t2'), proof)
    applyAgentEvent(history, event('prompt.started','p3','s2','t3'), proof)
    expect(history.sessions[0].turns[1].status).toBe('incomplete')
    expect(history.sessions[1].turns[0].status).toBe('incomplete')
    interruptOpenTurns(history)
    await writeAgentHistory(root, key, history)
    const bytes = await readFile(join(root, 'agent-history.enc'))
    expect(bytes.includes(Buffer.from(process.cwd()))).toBe(false)
    expect(bytes.includes(Buffer.from('Overlapping turns'))).toBe(false)
    expect((await readAgentHistory(root, key)).sessions[0].turns[0].status).toBe('complete')
    await expect(readAgentHistory(root, randomBytes(32))).rejects.toThrow()
    bytes[bytes.length - 1] ^= 1; await writeFile(join(root, 'agent-history.enc'), bytes)
    await expect(readAgentHistory(root, key)).rejects.toThrow()
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('never promotes missing or out-of-order capture to a complete turn', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-agent-gap-')), key = randomBytes(32)
  try {
    const h = await readAgentHistory(root, key), proof = { checkpoint: randomUUID(), verified: true }
    applyAgentEvent(h, event('prompt.started','p'), proof)
    applyAgentEvent(h, event('action.after','after','s1','t1','missing'), proof)
    applyAgentEvent(h, event('turn.ended','end'), proof)
    expect(h.sessions[0].turns[0].status).toBe('incomplete')
    expect(h.sessions[0].turns[0].reasons).toContain('Missing action start')
  } finally { await rm(root, { recursive: true, force: true }) }
})
