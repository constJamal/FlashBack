import { useEffect, useMemo, useRef, useState } from 'react'
import { buildHistoryGraph, type HistoryTimeline } from '../../../../../packages/core/src/history/graph'

type Camera = { yaw: number; pitch: number; zoom: number; x: number; y: number }
const initial: Camera = { yaw: -.35, pitch: .25, zoom: 1, x: 0, y: 0 }
type Point = { id: string; x: number; y: number; depth: number; active: boolean; label: string }

/** Perspective projection of shared graph coordinates. The canvas owns no GPU resources. */
export function GraphTimeline3D({ history, selected, select, fallback, visible }: {
  history: HistoryTimeline; selected: string | null; select: (id: string) => void; fallback: () => void; visible: Set<string>
}) {
  const graph = useMemo(() => buildHistoryGraph(history), [history])
  const [camera, setCamera] = useState(initial)
  const [size, setSize] = useState({ width: 240, height: 240 })
  const [hover, setHover] = useState('')
  const [page, setPage] = useState(0)
  const canvas = useRef<HTMLCanvasElement>(null)
  const points = useRef<Point[]>([])
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null)
  const animation = useRef<number | null>(null)
  const filtered = graph.nodes.filter(n => visible.has(n.entry.id))
  const nodes = filtered.slice(page * 150, (page + 1) * 150)
  const ids = nodes.map(n => n.entry.id).join(',')
  useEffect(() => {
    const el = canvas.current
    if (!el) return
    const observer = new ResizeObserver(() => setSize({ width: Math.max(1, el.clientWidth), height: Math.max(1, el.clientHeight) }))
    observer.observe(el)
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      setCamera(c => ({ ...c, zoom: Math.max(.25, Math.min(5, c.zoom * Math.exp(-e.deltaY * .001))) }))
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => {
      observer.disconnect(); el.removeEventListener('wheel', wheel); points.current = []
      if (animation.current !== null) cancelAnimationFrame(animation.current)
    }
  }, [])
  useEffect(() => {
    const el = canvas.current
    if (!el) return
    let ctx: CanvasRenderingContext2D | null
    try { ctx = el.getContext('2d') } catch { fallback(); return }
    if (!ctx) { fallback(); return }
    const ratio = Math.min(2, window.devicePixelRatio || 1)
    el.width = Math.round(size.width * ratio); el.height = Math.round(size.height * ratio)
    ctx.scale(ratio, ratio)
    const color = getComputedStyle(el).color
    const lanes = new Map([...new Set(nodes.map(n => n.lane))].map((l, i) => [l, i]))
    const span = Math.max(1, nodes.length - 1, lanes.size - 1)
    const scale = Math.min(size.width, size.height) * .75 / span * camera.zoom
    const projected = nodes.map((n, i): Point => {
      const x = i - (nodes.length - 1) / 2
      const z = (lanes.get(n.lane) ?? 0) - (lanes.size - 1) / 2
      const rx = x * Math.cos(camera.yaw) - z * Math.sin(camera.yaw)
      const rz = x * Math.sin(camera.yaw) + z * Math.cos(camera.yaw)
      const ry = -rz * Math.sin(camera.pitch)
      const depth = rz * Math.cos(camera.pitch)
      const perspective = 3 * span / Math.max(span, 3 * span + depth)
      return { id: n.entry.id, x: size.width / 2 + camera.x + rx * scale * perspective,
        y: size.height / 2 + camera.y + ry * scale * perspective, depth, active: n.active,
        label: `Checkpoint ${n.x + 1} · ${n.entry.status}` }
    })
    points.current = projected
    const map = new Map(projected.map(p => [p.id, p]))
    ctx.strokeStyle = color; ctx.globalAlpha = .35; ctx.lineWidth = 1.5
    for (const n of nodes) {
      const a = n.entry.parentState === 'known' && n.entry.parent ? map.get(n.entry.parent) : undefined
      const b = map.get(n.entry.id)!
      if (a) { ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke() }
    }
    ctx.globalAlpha = 1
    for (const p of projected.slice().sort((a, b) => b.depth - a.depth)) {
      ctx.beginPath(); ctx.arc(p.x, p.y, p.id === selected ? 7 : 4, 0, Math.PI * 2)
      ctx.fillStyle = p.id === selected ? '#3b82f6' : p.active ? '#5286a3' : '#a1a1aa'
      ctx.fill(); ctx.strokeStyle = color; ctx.stroke()
    }
  }, [camera, size, graph, ids, selected, fallback])
  function hit(x: number, y: number) {
    return points.current.slice().sort((a, b) => a.depth - b.depth).find(p => Math.hypot(p.x - x, p.y - y) < 10)
  }
  function reset() {
    if (animation.current !== null) cancelAnimationFrame(animation.current)
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { setCamera(initial); return }
    const start = performance.now(), from = camera
    const frame = (now: number) => {
      const t = Math.min(1, (now - start) / 180), k = 1 - (1 - t) ** 3
      setCamera({ yaw: from.yaw + (initial.yaw - from.yaw) * k, pitch: from.pitch + (initial.pitch - from.pitch) * k,
        zoom: from.zoom + (initial.zoom - from.zoom) * k, x: from.x * (1 - k), y: from.y * (1 - k) })
      if (t < 1) animation.current = requestAnimationFrame(frame)
      else animation.current = null
    }
    animation.current = requestAnimationFrame(frame)
  }
  return <section aria-label="Interactive 3D timeline" className="graph-timeline">
    <div className="graph-controls">
      <button aria-label="Zoom out" onClick={() => setCamera(c => ({ ...c, zoom: Math.max(.25, c.zoom / 1.25) }))}>−</button>
      <button aria-label="Zoom in" onClick={() => setCamera(c => ({ ...c, zoom: Math.min(5, c.zoom * 1.25) }))}>+</button>
      <button onClick={reset}>Fit view</button><button onClick={reset}>Reset camera</button>
    </div>
    <canvas ref={canvas} className="graph-3d" aria-label="3D checkpoint graph" data-yaw={camera.yaw} data-pan-x={camera.x} data-zoom={camera.zoom} tabIndex={0}
      onKeyDown={e => {
        if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
          e.preventDefault()
          setCamera(c => ({ ...c, yaw: c.yaw + (e.key === 'ArrowLeft' ? -.15 : e.key === 'ArrowRight' ? .15 : 0),
            pitch: Math.max(-1.4, Math.min(1.4, c.pitch + (e.key === 'ArrowUp' ? -.15 : e.key === 'ArrowDown' ? .15 : 0))) }))
        }
      }}
      onPointerDown={e => { drag.current = { x: e.clientX, y: e.clientY, moved: false }; e.currentTarget.setPointerCapture(e.pointerId) }}
      onPointerMove={e => {
        if (drag.current) {
          const dx = e.clientX - drag.current.x, dy = e.clientY - drag.current.y
          if (dx || dy) drag.current.moved = true
          drag.current.x = e.clientX; drag.current.y = e.clientY
          setCamera(c => e.shiftKey ? { ...c, x: c.x + dx, y: c.y + dy } :
            { ...c, yaw: c.yaw + dx * .01, pitch: Math.max(-1.4, Math.min(1.4, c.pitch + dy * .01)) })
        } else {
          const rect = e.currentTarget.getBoundingClientRect()
          setHover(hit(e.clientX - rect.left, e.clientY - rect.top)?.label ?? '')
        }
      }}
      onPointerUp={e => {
        if (drag.current && !drag.current.moved) {
          const rect = e.currentTarget.getBoundingClientRect(), p = hit(e.clientX - rect.left, e.clientY - rect.top)
          if (p) select(p.id)
        }
        drag.current = null
      }} onPointerCancel={() => { drag.current = null }} onPointerLeave={() => setHover('')} />
    <p className="graph-hint" aria-live="polite">{hover || 'Drag to rotate · Shift-drag to pan · Scroll to zoom'}</p>
    <label>Checkpoint <select aria-label="3D checkpoint" value={selected && nodes.some(n => n.entry.id === selected) ? selected : ''}
      onChange={e => { if (e.target.value) select(e.target.value) }}>
      <option value="">Select checkpoint</option>
      {nodes.map(n => <option key={n.entry.id} value={n.entry.id}>{n.x + 1} · {new Date(n.entry.createdAt).toLocaleString()}</option>)}
    </select></label>
    {filtered.length > 150 && <div className="graph-controls">
      <button disabled={!page} onClick={() => setPage(p => p - 1)}>Earlier</button>
      <span>{page + 1} / {Math.ceil(filtered.length / 150)}</span>
      <button disabled={(page + 1) * 150 >= filtered.length} onClick={() => setPage(p => p + 1)}>Later</button>
    </div>}
  </section>
}
