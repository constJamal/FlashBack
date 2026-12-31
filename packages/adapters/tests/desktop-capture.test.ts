import { describe, it, expect } from 'vitest'
import { createReceiver } from '../src/receiver'
import { createDesktopWitness } from '../src/desktop-witness'
import type { HookEvent } from '../src/contracts'
import { normalizeCodex } from '../src/codex'
import { join } from 'node:path'

const event = (type: HookEvent['type'], actionId = 'action-1'): HookEvent => ({ version: 1, projectId: 'desktop-probe', eventId: `${type}:${actionId}`, sessionId: 'desktop-session', turnId: 'desktop-turn', actionId, cwd: process.cwd(), source: 'codex', type, toolName: 'apply_patch', targetMatched: true })
describe('desktop mid-turn attachment', () => {
  it('attaches only to the explicitly bound desktop session without inventing a prompt event', async () => {
    const received: HookEvent[] = []
    const receiver = createReceiver({ projectId: 'desktop-probe', root: process.cwd(), attachSessionId: 'desktop-session', onEvent: async e => { received.push(e) } })
    expect((await receiver.receive({ ...event('action.before'), sessionId: 'other-session' })).status).toBe('rejected')
    expect((await receiver.receive(event('action.before'))).status).toBe('received')
    expect((await receiver.receive(event('action.after'))).status).toBe('received')
    expect(received.map(e => e.type)).toEqual(['action.before', 'action.after'])
    expect((await receiver.receive({ ...event('action.before', 'next-action'), turnId: 'next-turn' })).status).toBe('received')
  })
  it('refuses wrong target, unexpected bytes and overlapping action attribution', async () => {
    let bytes = Buffer.from('before')
    const proof = createDesktopWitness({ sessionId: 'desktop-session', expectedBefore: Buffer.from('before'), expectedAfter: Buffer.from('after'), readSample: async () => Buffer.from(bytes) })
    await proof.observe({ ...event('action.before'), targetMatched: false })
    bytes = Buffer.from('after')
    await proof.observe({ ...event('action.after'), targetMatched: false })
    expect(proof.report().verified).toBe(false)
    bytes = Buffer.from('before')
    await proof.observe(event('action.before', 'a'))
    await proof.observe(event('action.before', 'b'))
    bytes = Buffer.from('after')
    await proof.observe(event('action.after', 'b'))
    await proof.observe(event('action.after', 'a'))
    expect(proof.report().verified).toBe(false)
    expect(proof.report().ambiguousActions).toBeGreaterThan(0)
    await proof.observe(event('action.before', 'wrong-bytes'))
    bytes = Buffer.from('unexpected')
    await proof.observe(event('action.after', 'wrong-bytes'))
    expect(proof.report().verified).toBe(false)
  })
})
describe('real-action proof verifier', () => {
  it('marks only a single apply_patch update of the exact sample as a matching target', () => {
    const sample = join(process.cwd(), 'generated-sample.ts')
    const hook = { hook_event_name: 'PreToolUse', session_id: 'desktop-session', turn_id: 'desktop-turn', tool_use_id: 'a', tool_name: 'apply_patch', cwd: process.cwd() }
    expect(normalizeCodex({ ...hook, tool_input: { command: `*** Begin Patch\n*** Update File: ${sample}\n@@\n-before\n+after\n*** End Patch` } }, 'desktop-probe', sample)?.targetMatched).toBe(true)
    expect(normalizeCodex({ ...hook, tool_input: { command: '*** Update File: other.ts' } }, 'desktop-probe', sample)?.targetMatched).toBe(false)
    expect(normalizeCodex({ ...hook, tool_input: { command: `*** Update File: ${sample}\n*** Update File: other.ts` } }, 'desktop-probe', sample)?.targetMatched).toBe(false)
  })
  it('requires a paired real source event, changed bytes and a matching working file', async () => {
    let bytes = Buffer.from('before')
    const proof = createDesktopWitness({ sessionId: 'desktop-session', readSample: async () => Buffer.from(bytes) })
    await proof.observe(event('action.before'))
    expect(proof.report().verified).toBe(false)
    bytes = Buffer.from('after')
    await proof.observe(event('action.after'))
    expect(proof.report().verified).toBe(true)
    expect(proof.report()).toMatchObject({ pairedActions: 1, changedActions: 1, bytesMatch: true, sessionMatches: true })
  })
  it('refuses unpaired/mismatched/unchanged events and invalidates proof after later file changes', async () => {
    let bytes = Buffer.from('before')
    const proof = createDesktopWitness({ sessionId: 'desktop-session', readSample: async () => Buffer.from(bytes) })
    await proof.observe(event('action.after'))
    expect(proof.report().verified).toBe(false)
    await proof.observe(event('action.before'))
    await proof.observe(event('action.after', 'other-action'))
    expect(proof.report().verified).toBe(false)
    await proof.observe(event('action.after'))
    expect(proof.report().verified).toBe(false)
    await proof.observe(event('action.before', 'next'))
    bytes = Buffer.from('after')
    await proof.observe(event('action.after', 'next'))
    expect(proof.report().verified).toBe(true)
    bytes = Buffer.from('changed again')
    await proof.verifyCurrentFile()
    expect(proof.report().verified).toBe(false)
  })
})
