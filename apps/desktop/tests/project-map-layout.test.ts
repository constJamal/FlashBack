import { describe, expect, it } from 'vitest'
import { projectMapLayout, projectMapProject } from '../src/renderer/src/project-map-layout'
import type { TimelineEntry } from '../../../packages/core/src/history/timeline'

function entry(id: string, parent: string | null = null, parentState: TimelineEntry['parentState'] = parent ? 'known' : 'root'): TimelineEntry {
  return { id, parent, parentState, projectId: 'project', createdAt: '2026-01-01T00:00:00Z',
    children: [], order: 0, status: 'complete', warnings: [], changedFiles: 1, fileCount: 1,
    contexts: [], incomplete: false, branchId: null, source: 'manual' }
}

describe('project map layout', () => {
  it('shows recorded branches and keeps unknown or missing parents separate', () => {
    const nodes = projectMapLayout([entry('a'), entry('b', 'a'), entry('c', 'a'),
      entry('d', 'missing', 'missing'), entry('e', 'a', 'unknown')])
    expect(nodes.map(n => n.parent)).toEqual([null, 'a', 'a', null, null])
    expect(nodes[1].x).not.toBe(nodes[2].x)
    expect(nodes[0].y).toBeGreaterThan(nodes[1].y)
  })
  it('bounds the recent map without inventing links to omitted checkpoints', () => {
    const nodes = projectMapLayout([entry('a'), entry('b', 'a'), entry('c', 'b')], 2)
    expect(nodes.map(n => [n.entry.id, n.parent])).toEqual([['b', null], ['c', 'b']])
  })
  it('projects deterministically and responds to rotation', () => {
    const nodes = projectMapLayout([entry('a'), entry('b', 'a'), entry('c', 'a')])
    const first = projectMapProject(nodes[1], 0, 0)
    expect(projectMapProject(nodes[1], 0, 0)).toEqual(first)
    expect(projectMapProject(nodes[1], .8, .2)).not.toEqual(first)
    expect(Object.values(first).every(Number.isFinite)).toBe(true)
    expect(projectMapLayout([])).toEqual([])
  })
})
