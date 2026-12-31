import { expect, it } from 'vitest'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildTimeline, compareFiles } from '../src/history/timeline'
import { CheckpointIndex, type Checkpoint } from '../src/storage/checkpoint-index'
import { createCheckpoint } from '../src/capture/checkpoint-operation'

const hash = (n: number) => n.toString(16).padStart(64, '0')
function record(parent: string | null = null): Checkpoint {
  return { version: 1, id: randomUUID(), parent, createdAt: '2026-01-01T00:00:00Z', pinned: false, files: {}, deleted: [] }
}
it('orders equal timestamps by recorded order and preserves missing links', () => {
  expect(buildTimeline('p', []).entries).toEqual([])
  const a = record(), b = record(a.id), missing = record(randomUUID())
  expect(buildTimeline('p', [a]).entries[0].parentState).toBe('root')
  const entries = buildTimeline('p', [a, b, missing]).entries
  expect(entries.map(e => e.id)).toEqual([a.id, b.id, missing.id])
  expect(entries[0].children).toEqual([b.id])
  expect(entries[2]).toMatchObject({ parentState: 'missing', changedFiles: null })
  expect(entries[0].projectId).toBe('p')
  expect(() => buildTimeline('p', [{ ...a, parent: b.id }, b])).toThrow('Cyclic')
  expect(() => buildTimeline('p', [a, a])).toThrow()
})
it('never presents skipped or excluded paths as deleted', () => {
  const a = { ...record(), files: { 'a.txt': hash(1), 'secret/x': hash(2), 'gone': hash(3) } }
  const b = { ...record(a.id), files: { 'a.txt': hash(4) }, skipped: [{ path: 'secret', reason: 'unavailable' }] }
  expect(compareFiles(b, a)).toEqual([
    { path: 'a.txt', kind: 'modified' }, { path: 'gone', kind: 'deleted' },
    { path: 'secret', kind: 'excluded', reason: 'unavailable' },
    { path: 'secret/x', kind: 'excluded', reason: 'unavailable' }
  ])
})
it('retains recorded context, unknown sources and restore events without inventing links', () => {
  const a = record(), b = record(a.id)
  const agent = { version: 1 as const, seen: [], unknown: [{ checkpoint: b.id, at: a.createdAt, files: ['x'] }],
    sessions: [{ id: 'session', startedAt: a.createdAt, turns: [{ id: 'turn', startedAt: a.createdAt,
      before: a.id, after: b.id, status: 'complete' as const, reasons: [],
      actions: [{ id: 'action', before: a.id, after: b.id, startedAt: a.createdAt }] }] }] }
  const journal = { version: 1 as const, project: 'p', pending: null, history: [
    { id: randomUUID(), kind: 'undo' as const, safety: a.id, operations: [], completed: [], temporary: null }] }
  const result = buildTimeline('p', [a, b], agent, journal)
  expect(result.entries[0].contexts).toContainEqual({ session: 'session', turn: 'turn', action: 'action' })
  expect(result.entries[1].source).toBe('unknown')
  expect(result.events[0]).toMatchObject({ kind: 'undo', checkpoint: null, createdAt: null })
})
it('reads existing encrypted history after reopening without exposing names', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fb-history-')), project = join(root, 'project'), store = join(root, 'store'), key = randomBytes(32)
  try {
    await mkdir(project); await writeFile(join(project, 'private.txt'), 'secret')
    await createCheckpoint(project, store, key, {}, 'manual')
    const records = await (await CheckpointIndex.open(join(store, 'index'), key)).list()
    expect(buildTimeline('p', records).entries[0]).toMatchObject({ source: 'manual', changedFiles: 1 })
    const { readFile } = await import('node:fs/promises')
    expect((await readFile(join(store, 'index', 'index.enc'))).includes(Buffer.from('private.txt'))).toBe(false)
    expect(() => buildTimeline('p', [{ ...records[0], files: { '../escape': hash(1) } }])).toThrow()
    await expect(CheckpointIndex.open(join(store, 'index'), randomBytes(32))).rejects.toThrow()
  } finally { key.fill(0); await rm(root, { recursive: true, force: true }) }
})
