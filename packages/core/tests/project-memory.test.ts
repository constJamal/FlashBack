import { expect, it } from 'vitest'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CheckpointIndex } from '../src/storage/checkpoint-index'
import { writeRestoreJournal } from '../src/restore/journal'
import { writeAgentHistory } from '../src/agent/history'
import { agentMemoryContext, memoryExcerpt, syncProjectMemory } from '../src/memory/project-memory'
import { normalizeCodex } from '../../adapters/src/codex'
import { normalizeClaude } from '../../adapters/src/claude'

it('keeps linked memory encrypted, inherits notes, and follows a rewind without future notes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fb-memory-')), key = randomBytes(32)
  try {
    const initial = await syncProjectMemory(root, key)
    expect(initial.checkpoint).toBeNull()
    expect(initial.documents['context.md']).toContain('[Progress](progress.md)')
    const index = await CheckpointIndex.open(join(root, 'index'), key)
    const a = await index.commit({ 'a.txt': '1'.repeat(64) })
    await syncProjectMemory(root, key, null, { checkpoint: a.id, notes: { context: 'Original goal', decisions: 'Use local files' } })
    const b = await index.commit({ 'a.txt': '2'.repeat(64) })
    expect((await syncProjectMemory(root, key)).notes.context).toBe('Original goal')
    await syncProjectMemory(root, key, undefined, { checkpoint: b.id, notes: { context: 'Later goal', decisions: 'Later decision' } })
    await expect(syncProjectMemory(root, key, undefined, { checkpoint: a.id, notes: { context: '', decisions: '' } })).rejects.toThrow('changed')
    await writeRestoreJournal(root, key, { version: 1, project: root, pending: null, history: [
      { id: randomUUID(), kind: 'restore', safety: b.id, targetCheckpoint: a.id, operations: [], completed: [], temporary: null }
    ] })
    const rewound = await syncProjectMemory(root, key)
    expect(rewound.checkpoint).toBe(a.id)
    expect(rewound.notes).toEqual({ context: 'Original goal', decisions: 'Use local files' })
    expect(rewound.documents['progress.md']).not.toContain(b.id)
    expect(agentMemoryContext(rewound)).not.toContain('Later goal')
    const c = await index.commit({ 'a.txt': '3'.repeat(64) })
    const branch = await syncProjectMemory(root, key)
    expect(branch.checkpoint).toBe(c.id)
    expect(branch.notes.context).toBe('Original goal')
    const bytes = await readFile(join(root, 'memory', 'memory.enc'))
    expect(bytes.includes(Buffer.from('Original goal'))).toBe(false)
    await expect(syncProjectMemory(root, randomBytes(32))).rejects.toThrow()
    bytes[bytes.length - 1] ^= 1
    await writeFile(join(root, 'memory', 'memory.enc'), bytes)
    await expect(syncProjectMemory(root, key)).rejects.toThrow()
  } finally { key.fill(0); await rm(root, { recursive: true, force: true }) }
})

it('uses only reports linked to the active history and bounds agent context', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fb-memory-report-')), key = randomBytes(32)
  try {
    const index = await CheckpointIndex.open(join(root, 'index'), key)
    const a = await index.commit({}), b = await index.commit({ 'x': '2'.repeat(64) })
    await writeAgentHistory(root, key, { version: 1, seen: [], sessions: [{ id: 'session', startedAt: a.createdAt, turns: [
      { id: 'turn', startedAt: a.createdAt, endedAt: b.createdAt, before: a.id, after: b.id, status: 'complete',
        reasons: [], actions: [], prompt: 'Build the page', summary: 'Added the page. api_key=not-for-sharing' }
    ] }] })
    const view = await syncProjectMemory(root, key)
    expect(view.documents['context.md']).toContain('Build the page')
    expect(view.documents['progress.md']).toContain('Added the page.')
    expect(agentMemoryContext(view)).not.toContain('not-for-sharing')
    const privateView = await syncProjectMemory(root, key, undefined, undefined, false)
    expect(agentMemoryContext(privateView)).toBe('')
    expect((await syncProjectMemory(root, key)).share).toBe(false)
    const first = 'a'.repeat(40), second = 'b'.repeat(40), third = 'c'.repeat(40)
    await syncProjectMemory(root, key, first, undefined, undefined, [first])
    const commits = await syncProjectMemory(root, key, third, undefined, undefined, [third, second, first])
    expect(commits.documents['progress.md']).toContain(second)
    expect(commits.documents['progress.md']).toContain(third)
    await syncProjectMemory(root, key, undefined, { checkpoint: b.id, notes: { context: 'api_key=example', decisions: 'Use local storage' } }, true)
    expect(agentMemoryContext(await syncProjectMemory(root, key))).not.toContain('api_key=example')
    expect(Buffer.byteLength(agentMemoryContext(view))).toBeLessThanOrEqual(6000)
    expect(memoryExcerpt('password=example ghp_abcdefghijklmnop')).toBe('[redacted] [redacted]')
    for (const normalize of [normalizeCodex, normalizeClaude]) {
      const event = normalize({ hook_event_name: 'Stop', session_id: 's', turn_id: 't', cwd: root,
        last_assistant_message: 'Done. password=example' }, 'project')
      expect(event?.summary).toBe('Done. [redacted]')
    }
  } finally { key.fill(0); await rm(root, { recursive: true, force: true }) }
})
