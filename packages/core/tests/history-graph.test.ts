import { expect, it } from 'vitest'
import { randomUUID, randomBytes } from 'node:crypto'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildHistoryGraph } from '../src/history/graph'
import { buildTimeline } from '../src/history/timeline'
import { createCheckpoint } from '../src/capture/checkpoint-operation'
import { CheckpointIndex, type Checkpoint } from '../src/storage/checkpoint-index'

const record = (parent: string | null = null): Checkpoint => ({
  version: 1, id: randomUUID(), parent, createdAt: '2026-01-01T00:00:00Z',
  pinned: false, files: {}, deleted: []
})
it('shares deterministic coordinates and only draws known ancestry', () => {
  const a = record(), b = record(a.id), c = record(a.id), missing = record(randomUUID())
  const history = buildTimeline('project', [a, b, c, missing])
  history.cursor = c.id
  const graph = buildHistoryGraph(history)
  expect(graph.edges).toEqual([{ from: a.id, to: b.id }, { from: a.id, to: c.id }])
  expect(graph.nodes.filter(n => n.active).map(n => n.entry.id)).toEqual([a.id, c.id])
  expect(graph.nodes.map(n => n.x)).toEqual([0, 1, 2, 3])
  expect(buildHistoryGraph(history)).toEqual(graph)
  expect(graph.branches).toEqual(history.branches)
  expect(graph.events).toEqual(history.events)
  expect(buildHistoryGraph(buildTimeline('project', [])).nodes).toEqual([])
})
it('loads encrypted history after restart without writing working files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fb-graph-')), project = join(root, 'project'), store = join(root, 'store'), key = randomBytes(32)
  try {
    await mkdir(project); await writeFile(join(project, 'private.txt'), 'private content')
    await createCheckpoint(project, store, key, {}, 'manual')
    const records = await (await CheckpointIndex.open(join(store, 'index'), key)).list()
    expect(buildHistoryGraph(buildTimeline('project', records)).nodes).toHaveLength(1)
    expect(await readFile(join(project, 'private.txt'), 'utf8')).toBe('private content')
    expect((await readFile(join(store, 'index', 'index.enc'))).includes(Buffer.from('private.txt'))).toBe(false)
    await expect(CheckpointIndex.open(join(store, 'index'), randomBytes(32))).rejects.toThrow()
  } finally { key.fill(0); await rm(root, { recursive: true, force: true }) }
})
it('lays out a long history without fabricating links or moving existing nodes', () => {
  const records: Checkpoint[] = []
  for (let i = 0; i < 10000; i++) records.push(record(records.at(-1)?.id ?? null))
  const prefix = buildHistoryGraph(buildTimeline('project', records.slice(0, 1000)))
  const graph = buildHistoryGraph(buildTimeline('project', records))
  expect(graph.nodes).toHaveLength(10000)
  expect(graph.edges).toHaveLength(9999)
  expect(graph.nodes.slice(0, 1000).map(({ x, lane, depth }) => ({ x, lane, depth })))
    .toEqual(prefix.nodes.map(({ x, lane, depth }) => ({ x, lane, depth })))
})
