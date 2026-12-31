import type { buildTimeline, TimelineEntry } from './timeline'

export type HistoryTimeline = ReturnType<typeof buildTimeline>
export type GraphNode = {
  entry: TimelineEntry
  x: number
  lane: number
  depth: number
  active: boolean
}
export type GraphEdge = { from: string; to: string }
export type HistoryGraph = {
  nodes: GraphNode[]; edges: GraphEdge[]; cursor: string | null
  branches: HistoryTimeline['branches']; events: HistoryTimeline['events']
}

/** Layout coordinates are shared by both views. Only recorded links are drawn. */
export function buildHistoryGraph(history: HistoryTimeline): HistoryGraph {
  const byId = new Map(history.entries.map(entry => [entry.id, entry]))
  const active = new Set<string>()
  let cursor = history.cursor
  while (cursor && !active.has(cursor)) {
    const entry = byId.get(cursor)
    if (!entry) break
    active.add(cursor)
    cursor = entry.parentState === 'known' ? entry.parent : null
  }
  const lanes = new Map<string, number>()
  const nodes: GraphNode[] = [], edges: GraphEdge[] = []
  for (const entry of history.entries) {
    const branch = entry.branchId ?? entry.id
    if (!lanes.has(branch)) lanes.set(branch, lanes.size)
    const lane = lanes.get(branch)!
    nodes.push({ entry, x: nodes.length, lane, depth: lane, active: active.has(entry.id) })
    if (entry.parentState === 'known' && entry.parent && byId.has(entry.parent)) {
      edges.push({ from: entry.parent, to: entry.id })
    }
  }
  return { nodes, edges, cursor: history.cursor, branches: history.branches, events: history.events }
}
