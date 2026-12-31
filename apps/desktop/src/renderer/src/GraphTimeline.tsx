import { useMemo, useRef, useState } from 'react'
import { buildHistoryGraph, type HistoryTimeline } from '../../../../../packages/core/src/history/graph'

export function GraphTimeline({ history, selected, select, visible }: {
  history: HistoryTimeline; selected: string | null; select: (id: string) => void; visible: Set<string>
}) {
  const graph = useMemo(() => buildHistoryGraph(history), [history])
  const [zoom, setZoom] = useState(1)
  const [offset, setOffset] = useState(0)
  const viewport = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null)
  const limit = 200
  const start = Math.min(offset, Math.max(0, graph.nodes.length - 1))
  const filtered = graph.nodes.filter(n => visible.has(n.entry.id))
  const nodes = filtered.slice(start, start + limit)
  const lanes = new Map([...new Set(nodes.map(n => n.lane))].map((lane, i) => [lane, i]))
  const positions = new Map(nodes.map((n, i) => [n.entry.id, { x: 40 + i * 100, y: 42 + lanes.get(n.lane)! * 42 }]))
  const width = Math.max(220, nodes.length * 100 + 40)
  const height = Math.max(100, 84 + lanes.size * 42)
  function fit() {
    setZoom(Math.max(0.25, Math.min(1, (viewport.current?.clientWidth ?? 400) / width)))
    viewport.current?.scrollTo(0, 0)
  }
  return <section className="graph-timeline" aria-label="Interactive 2D timeline">
    <div className="graph-controls">
      <button onClick={() => setZoom(z => Math.max(.25, z / 1.25))} aria-label="Zoom out">−</button>
      <button onClick={() => setZoom(z => Math.min(3, z * 1.25))} aria-label="Zoom in">+</button>
      <button onClick={fit}>Fit view</button>
      <button onClick={() => { setZoom(1); viewport.current?.scrollTo(0, 0) }}>Reset view</button>
    </div>
    <div className="graph-viewport" ref={viewport} onPointerDown={e => {
      if ((e.target as Element).closest('[role="button"]')) return
      drag.current = { x: e.clientX, y: e.clientY, left: e.currentTarget.scrollLeft, top: e.currentTarget.scrollTop }
      e.currentTarget.setPointerCapture(e.pointerId)
    }} onPointerMove={e => {
      if (drag.current) { e.currentTarget.scrollLeft = drag.current.left + drag.current.x - e.clientX
        e.currentTarget.scrollTop = drag.current.top + drag.current.y - e.clientY }
    }} onPointerUp={() => { drag.current = null }} onPointerCancel={() => { drag.current = null }}>
      <svg width={width * zoom} height={height * zoom} viewBox={`0 0 ${width} ${height}`} aria-label="Checkpoint ancestry">
        {nodes.map(node => {
          const edge = node.entry.parentState === 'known' ? node.entry.parent : null
          const a = edge ? positions.get(edge) : null, b = positions.get(node.entry.id)
          return a && b ? <path key={node.entry.id} d={`M ${a.x} ${a.y} L ${b.x} ${b.y}`} className="graph-edge" /> : null
        })}
        {nodes.map(n => {
          const p = positions.get(n.entry.id)!
          const label = `Checkpoint ${n.x + 1}, ${n.entry.status}`
          return <g key={n.entry.id} role="button" tabIndex={0} aria-label={label} aria-pressed={selected === n.entry.id}
            onClick={() => select(n.entry.id)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(n.entry.id) } }}>
            <title>{label} · {new Date(n.entry.createdAt).toLocaleString()} · {n.entry.source}</title>
            <rect x={p.x - 18} y={p.y - 14} width={36} height={46} fill="transparent" />
            <circle cx={p.x} cy={p.y} r={selected === n.entry.id ? 11 : 8}
              className={`graph-node ${n.active ? 'active' : ''} ${selected === n.entry.id ? 'chosen' : ''}`} />
            <text x={p.x} y={p.y + 25} textAnchor="middle">{n.x + 1}{n.entry.incomplete ? ' !' : ''}</text>
          </g>
        })}
      </svg>
    </div>
    {filtered.length > limit && <div className="graph-controls">
      <button disabled={!start} onClick={() => setOffset(Math.max(0, start - limit))}>Earlier</button>
      <span>{start + 1}–{Math.min(start + limit, filtered.length)} of {filtered.length}</span>
      <button disabled={start + limit >= filtered.length} onClick={() => setOffset(start + limit)}>Later</button>
    </div>}
  </section>
}
