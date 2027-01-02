import type { TimelineEntry } from '../../../../../packages/core/src/history/timeline'

export type MapNode = { entry: TimelineEntry; x: number; y: number; z: number; parent: string | null }

/** Lay out only recorded links. Missing or filtered parents start separate trees. */
export function projectMapLayout(entries: TimelineEntry[], limit = 80): MapNode[] {
  const recent = entries.slice(-limit)
  const byId = new Map(recent.map(e => [e.id, e]))
  const children = new Map<string, string[]>()
  const roots: string[] = []
  for (const e of recent) {
    const parent = e.parentState === 'known' && e.parent && byId.has(e.parent) ? e.parent : null
    if (parent) children.set(parent, [...(children.get(parent) ?? []), e.id])
    else roots.push(e.id)
  }
  const positions = new Map<string, { slot: number; depth: number }>()
  const visiting = new Set<string>()
  let slot = 0, maxDepth = 0
  function visit(id: string, depth: number): number {
    if (visiting.has(id) || positions.has(id)) return slot++
    visiting.add(id)
    maxDepth = Math.max(maxDepth, depth)
    const descendants = (children.get(id) ?? []).filter(child => !visiting.has(child))
    const x = descendants.length ? descendants.map(child => visit(child, depth + 1)).reduce((a, b) => a + b, 0) / descendants.length : slot++
    positions.set(id, { slot: x, depth })
    visiting.delete(id)
    return x
  }
  for (const root of roots) { visit(root, 0); slot += .5 }
  // Defensive fallback for malformed or cyclic input, without inventing links.
  for (const e of recent) if (!positions.has(e.id)) visit(e.id, 0)
  const span = Math.max(1, slot - 1.5)
  return recent.map((entry, i) => {
    const pos = positions.get(entry.id)!
    const depth = pos.depth / Math.max(1, maxDepth)
    const lane = slot <= 1.5 ? 0 : (pos.slot - span / 2) / span
    return { entry, parent: entry.parentState === 'known' && entry.parent && byId.has(entry.parent) ? entry.parent : null,
      x: lane * 1.55 + Math.sin(pos.depth * .85) * .25,
      y: maxDepth ? .86 - depth * 1.72 : 0,
      z: Math.sin(pos.depth * .55 + pos.slot * 1.7) * .32 + Math.cos(i * .31) * .08 }
  })
}

export function projectMapProject(node: Pick<MapNode, 'x' | 'y' | 'z'>, yaw: number, pitch: number) {
  const x = node.x * Math.cos(yaw) + node.z * Math.sin(yaw)
  const z = -node.x * Math.sin(yaw) + node.z * Math.cos(yaw)
  const y = node.y * Math.cos(pitch) - z * Math.sin(pitch)
  const depth = node.y * Math.sin(pitch) + z * Math.cos(pitch)
  const perspective = 3.8 / Math.max(2.5, 3.8 + depth)
  return { x: x * perspective, y: y * perspective, depth, perspective }
}

/** Decorative field only. These points never represent checkpoints or ancestry. */
export function projectMapField() {
  let seed = 47
  const random = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646 }
  const points: Array<{ x: number; y: number; z: number }> = []
  for (let i = 0; i < 100; i++) {
    const y = random() * 1.9 - .95
    const angle = random() * Math.PI * 2
    const width = Math.sqrt(1 - y * y) * (.84 + .1 * Math.cos(y * 5))
    const radius = width * (.72 + random() * .28)
    points.push({ x: Math.cos(angle) * radius, y, z: Math.sin(angle) * radius * .7 })
  }
  const edges: Array<[number, number]> = []
  for (let i = 0; i < points.length; i++) {
    const a = points[i]
    const neighbors = points.map((b, j) => ({ j, d: Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) }))
      .filter(n => n.j > i && n.d < .38).sort((a, b) => a.d - b.d).slice(0, 2)
    for (const n of neighbors) edges.push([i, n.j])
  }
  return { points, edges }
}
