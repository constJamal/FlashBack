import { describe, it, expect } from 'vitest'
import { normalizeCodex } from '../src/codex'
import { createReceiver } from '../src/receiver'
import { parseEvent, type HookEvent } from '../src/contracts'

it('validates the new shared source contract without enabling unverified sources', async () => {
  const candidate: HookEvent = { version: 1, eventId: 'event', projectId: 'project-1', sessionId: 'session',
    source: 'antigravity-cli', agentVersion: '2.0.6', type: 'prompt.started', cwd: process.cwd(), turnId: 'turn' }
  expect(parseEvent(candidate)).toEqual(candidate)
  expect(() => parseEvent({ ...candidate, agentVersion: undefined })).toThrow()
  expect(() => parseEvent({ ...candidate, agentVersion: 'unknown' })).toThrow()
  expect(() => parseEvent({ ...candidate, turnId: undefined })).toThrow()
  const receiver = createReceiver({ projectId: 'project-1', root: process.cwd(), onEvent: async () => true })
  expect(await receiver.receive(candidate)).toMatchObject({ status: 'rejected', durable: false })
})

const root = process.cwd()
const event = (type: HookEvent['type'], eventId: string, extra: Partial<HookEvent> = {}): HookEvent => ({
  version: 1, eventId, projectId: 'project-1', sessionId: 'session-1', source: 'codex', type, cwd: root, turnId: 'turn-1', ...extra
})
describe('Codex normalization', () => {
  it('keeps lifecycle identifiers and removes prompts, commands, responses and transcripts', () => {
    const value = normalizeCodex({ hook_event_name: 'PreToolUse', session_id: 's1', turn_id: 't1', tool_use_id: 'a1', cwd: root, prompt: 'SECRET', tool_input: { command: 'SECRET' }, transcript_path: 'SECRET' }, 'project-1')
    expect(value?.type).toBe('action.before')
    expect(value?.actionId).toBe('a1')
    expect(JSON.stringify(value)).not.toContain('SECRET')
    expect(normalizeCodex({ hook_event_name: 'Unknown', cwd: root }, 'project-1')).toBeUndefined()
  })
})
describe('bounded event protocol', () => {
  it('rejects unknown fields, versions, oversized values and incomplete action identifiers', () => {
    expect(() => parseEvent({ ...event('prompt.started', 'p'), unexpected: 'secret' })).toThrow()
    expect(parseEvent({ ...event('prompt.started', 'p'), prompt: 'context' }).prompt).toBe('context')
    expect(() => parseEvent({ ...event('prompt.started', 'p'), prompt: 'x'.repeat(2001) })).toThrow()
    expect(() => parseEvent({ ...event('action.before', 'p', { actionId: 'a' }), prompt: 'secret' })).toThrow()
    expect(() => parseEvent({ ...event('prompt.started', 'p'), version: 2 })).toThrow()
    expect(() => parseEvent({ ...event('prompt.started', 'p'), eventId: 'x'.repeat(20000) })).toThrow()
    expect(() => parseEvent(event('action.before', 'a'))).toThrow()
  })
  it('waits for processing, deduplicates retries and rejects wrong order/project/root/session', async () => {
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const receiver = createReceiver({ projectId: 'project-1', root, onEvent: () => gate })
    let acknowledged = false
    const waiting = receiver.receive(event('prompt.started', 'p')).then(result => { acknowledged = true; return result })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(acknowledged).toBe(false)
    release()
    expect(await waiting).toEqual({ status: 'received', durable: false })
    expect((await receiver.receive(event('prompt.started', 'p'))).status).toBe('duplicate')
    expect((await receiver.receive(event('action.after', 'after', { actionId: 'a1' }))).status).toBe('rejected')
    expect((await receiver.receive(event('action.before', 'before', { actionId: 'a1', projectId: 'wrong' }))).status).toBe('rejected')
    expect((await receiver.receive(event('action.before', 'before', { actionId: 'a1', sessionId: 'unknown' }))).status).toBe('rejected')
    expect((await receiver.receive(event('action.before', 'before', { actionId: 'a1', cwd: 'C:\\outside' }))).status).toBe('rejected')
    expect((await receiver.receive(event('action.before', 'before', { actionId: 'a1' }))).status).toBe('received')
    expect((await receiver.receive(event('action.after', 'after', { actionId: 'a1', failed: true }))).status).toBe('received')
    expect((await receiver.receive(event('turn.ended', 'end'))).status).toBe('received')
    expect(receiver.count()).toBe(4)
  })
  it('keeps parallel sessions separate and does not acknowledge failed handlers', async () => {
    const receiver = createReceiver({ projectId: 'project-1', root, onEvent: async () => {} })
    expect((await receiver.receive(event('prompt.started', 'p1'))).status).toBe('received')
    expect((await receiver.receive(event('prompt.started', 'p2', { sessionId: 's2' }))).status).toBe('received')
    expect((await receiver.receive(event('turn.interrupted', 'i1'))).status).toBe('received')
    expect((await receiver.receive(event('action.before', 'b1', { actionId: 'a1' }))).status).toBe('rejected')
    const broken = createReceiver({ projectId: 'project-1', root, onEvent: async () => { throw new Error('SECRET') } })
    const reply = await broken.receive(event('prompt.started', 'p'))
    expect(reply.status).toBe('rejected')
    expect(JSON.stringify(reply)).not.toContain('SECRET')
    expect(broken.count()).toBe(0)
  })
})

it('acknowledges durable receipts only after the handler confirms persistence', async () => {
  const receiver = createReceiver({ projectId: 'project-1', root, onEvent: async () => true })
  expect(await receiver.receive(event('prompt.started', 'persisted'))).toEqual({ status: 'received', durable: true })
  expect(await receiver.receive(event('prompt.started', 'persisted'))).toEqual({ status: 'duplicate', durable: true })
  const failed = createReceiver({ projectId: 'project-1', root, onEvent: async () => { throw new Error('disk full') } })
  expect((await failed.receive(event('prompt.started', 'failed'))).durable).toBe(false)
})

it('rejects a different source and interrupts a turn with a missing action end', async () => {
  const received: HookEvent[] = []
  const receiver = createReceiver({ projectId: 'project-1', root, source: 'codex', onEvent: async e => { received.push(e); return true } })
  expect((await receiver.receive({ ...event('prompt.started', 'other'), source: 'claude' })).status).toBe('rejected')
  await receiver.receive(event('prompt.started', 'p'))
  await receiver.receive(event('action.before', 'b', { actionId: 'a' }))
  await receiver.receive(event('turn.ended', 'end'))
  expect(received.at(-1)?.type).toBe('turn.interrupted')
})
