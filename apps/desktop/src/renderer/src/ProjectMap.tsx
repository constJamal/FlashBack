import { useEffect, useMemo, useRef, useState } from 'react'
import { Maximize2, Minus, Plus, RotateCcw } from 'lucide-react'
import type { FlashbackApi } from '../../shared/contracts'
import { projectMapField, projectMapLayout, projectMapProject } from './project-map-layout'

type Timeline = Awaited<ReturnType<FlashbackApi['timeline']>>
type Camera = { yaw: number; pitch: number; zoom: number }
type Dot = { id: string; x: number; y: number; depth: number; radius: number; label: string }
const initial: Camera = { yaw: -.3, pitch: .17, zoom: 1 }

export function ProjectMap({ project, revision, inspect, openHistory }: {
  project: string | null; revision: string; inspect: (id: string) => void; openHistory: () => void
}) {
  const [data, setData] = useState<Timeline | null>(null)
  const [failed, setFailed] = useState(false)
  const [camera, setCamera] = useState(initial)
  const [size, setSize] = useState({ width: 320, height: 340 })
  const [hover, setHover] = useState('')
  const [motion, setMotion] = useState(false)
  const canvas = useRef<HTMLCanvasElement>(null)
  const dots = useRef<Dot[]>([])
  const dragging = useRef<{ x: number; y: number; moved: boolean } | null>(null)
  const nodes = useMemo(() => projectMapLayout(data?.entries ?? []), [data])
  const field = useMemo(projectMapField, [])

  useEffect(() => {
    let live = true
    setFailed(false)
    if (project) void window.flashback.timeline().then(v => { if (live) setData(v) })
      .catch(() => { if (live) setFailed(true) })
    return () => { live = false }
  }, [project, revision])
  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)')
    const update = () => setMotion(!media.matches)
    update(); media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  useEffect(() => {
    const el = canvas.current
    if (!el) return
    const observer = new ResizeObserver(() => setSize({ width: Math.max(1, el.clientWidth), height: Math.max(1, el.clientHeight) }))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    const el = canvas.current
    if (!el) return
    let ctx: CanvasRenderingContext2D | null = null
    try { ctx = el.getContext('2d') } catch { /* The checkpoint picker remains available. */ }
    if (!ctx) return
    const ratio = Math.min(2, window.devicePixelRatio || 1)
    el.width = Math.round(size.width * ratio); el.height = Math.round(size.height * ratio)
    ctx.scale(ratio, ratio)
    let frame = 0, last = 0
    const draw = (time: number) => {
      if (last && time - last < 55) { frame = requestAnimationFrame(draw); return }
      last = time
      const { width: w, height: h } = size
      const style = getComputedStyle(el)
      const ink = style.getPropertyValue('--map-line').trim() || '#428e86'
      const glow = style.getPropertyValue('--map-glow').trim() || '#14a999'
      const faint = style.getPropertyValue('--map-faint').trim() || '#86b5ad'
      const center = { x: w / 2, y: h / 2 }
      ctx.clearRect(0, 0, w, h)
      const yaw = camera.yaw + (motion && !hover && !dragging.current ? Math.sin(time * .00035) * .11 : 0)
      const scale = Math.min(w * .43, h * .44) * camera.zoom
      // The faint, rotating field is decorative. Only the brighter points below are saved checkpoints.
      const fieldPoints = field.points.map(n => {
        const p = projectMapProject(n, yaw, camera.pitch)
        return { x: center.x + p.x * scale * 1.5, y: center.y - p.y * scale * 1.08, depth: p.depth }
      })
      ctx.strokeStyle = faint; ctx.fillStyle = faint; ctx.lineWidth = .75; ctx.globalAlpha = .48
      for (const [a, b] of field.edges) {
        const p = fieldPoints[a], q = fieldPoints[b]
        ctx.beginPath(); ctx.moveTo(p.x, p.y)
        ctx.quadraticCurveTo((p.x + q.x) / 2 + (p.y - q.y) * .12, (p.y + q.y) / 2, q.x, q.y); ctx.stroke()
      }
      for (const p of fieldPoints) {
        ctx.beginPath(); ctx.arc(p.x, p.y, Math.max(.7, 1.5 - p.depth * .35), 0, Math.PI * 2); ctx.fill()
      }
      ctx.globalAlpha = 1
      const projected = nodes.map(n => {
        const p = projectMapProject(n, yaw, camera.pitch)
        return { id: n.entry.id, parent: n.parent, x: center.x + p.x * scale, y: center.y - p.y * scale,
          depth: p.depth, radius: Math.max(3.2, Math.min(7, 4.5 * p.perspective)),
          label: new Date(n.entry.createdAt).toLocaleString() + ' · ' + (n.entry.changedFiles === null ? 'Changes unknown' : n.entry.changedFiles + ' files changed') }
      })
      dots.current = projected
      const byId = new Map(projected.map(p => [p.id, p]))
      ctx.strokeStyle = ink; ctx.lineWidth = 2.3; ctx.globalAlpha = .95
      for (const p of projected) {
        const parent = p.parent ? byId.get(p.parent) : null
        if (!parent) continue
        ctx.beginPath(); ctx.moveTo(parent.x, parent.y)
        ctx.bezierCurveTo(parent.x, (parent.y + p.y) / 2, p.x, (parent.y + p.y) / 2, p.x, p.y); ctx.stroke()
      }
      ctx.globalAlpha = 1
      const latest = projected.at(-1)?.id
      for (const p of projected.slice().sort((a, b) => b.depth - a.depth)) {
        const bright = p.id === latest || p.label === hover
        if (bright) {
          ctx.globalAlpha = .19; ctx.fillStyle = glow
          ctx.beginPath(); ctx.arc(p.x, p.y, p.radius + 8, 0, Math.PI * 2); ctx.fill(); ctx.globalAlpha = 1
        }
        ctx.fillStyle = bright ? glow : ink
        ctx.beginPath(); ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2); ctx.fill()
      }
      if (motion && nodes.length && !hover && !document.hidden) frame = requestAnimationFrame(draw)
    }
    const redraw = () => {
      cancelAnimationFrame(frame)
      if (!document.hidden) { last = 0; frame = requestAnimationFrame(draw) }
    }
    const theme = new MutationObserver(redraw)
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    document.addEventListener('visibilitychange', redraw)
    frame = requestAnimationFrame(draw)
    return () => { cancelAnimationFrame(frame); theme.disconnect(); document.removeEventListener('visibilitychange', redraw) }
  }, [nodes, camera, size, hover, motion, field])

  function hit(x: number, y: number) {
    return dots.current.slice().sort((a, b) => a.depth - b.depth).find(p => Math.hypot(p.x - x, p.y - y) < 11)
  }
  function zoom(factor: number) { setCamera(c => ({ ...c, zoom: Math.max(.6, Math.min(2.2, c.zoom * factor)) })) }
  return <aside className="project-map" aria-label="Project map">
    <div className="map-heading"><div><h2>Project map</h2><p>Explore your saved checkpoints</p></div>
      <button className="map-icon" aria-label="Open history" title="Open history" disabled={!project} onClick={openHistory}><Maximize2 size={15} /></button>
    </div>
    <div className="map-stage">
      <canvas ref={canvas} tabIndex={0} aria-label="Interactive project checkpoint map" data-yaw={camera.yaw} data-zoom={camera.zoom}
        onKeyDown={e => {
          if (['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)) {
            e.preventDefault(); setCamera(c => ({ ...c, yaw: c.yaw + (e.key === 'ArrowLeft' ? -.18 : e.key === 'ArrowRight' ? .18 : 0),
              pitch: Math.max(-1.2, Math.min(1.2, c.pitch + (e.key === 'ArrowUp' ? -.12 : e.key === 'ArrowDown' ? .12 : 0))) }))
          }
          if (e.key === 'Home') setCamera(initial)
        }}
        onPointerDown={e => { dragging.current = { x: e.clientX, y: e.clientY, moved: false }; e.currentTarget.setPointerCapture(e.pointerId) }}
        onPointerMove={e => {
          const drag = dragging.current
          if (drag) {
            const dx = e.clientX - drag.x, dy = e.clientY - drag.y
            if (dx || dy) drag.moved = true
            drag.x = e.clientX; drag.y = e.clientY
            setCamera(c => ({ ...c, yaw: c.yaw + dx * .012, pitch: Math.max(-1.2, Math.min(1.2, c.pitch + dy * .012)) }))
          } else {
            const r = e.currentTarget.getBoundingClientRect(); setHover(hit(e.clientX - r.left, e.clientY - r.top)?.label ?? '')
          }
        }}
        onPointerUp={e => {
          if (dragging.current && !dragging.current.moved) {
            const r = e.currentTarget.getBoundingClientRect(), p = hit(e.clientX - r.left, e.clientY - r.top)
            if (p) inspect(p.id)
          }
          dragging.current = null
        }} onPointerCancel={() => { dragging.current = null }} onPointerLeave={() => setHover('')} />
      {!nodes.length && <p className="map-empty">{failed ? 'Map unavailable. Open history to try again.' : project && !data ? 'Loading map…' : 'Your checkpoints will appear here.'}</p>}
    </div>
    <div className="map-footer">
      <span>{hover || (nodes.length ? 'Bright points are checkpoints' : 'No checkpoints yet')}</span>
      <div className="map-tools">
        <button className="map-icon" aria-label="Zoom out of map" onClick={() => zoom(.8)}><Minus size={14} /></button>
        <button className="map-icon" aria-label="Zoom into map" onClick={() => zoom(1.25)}><Plus size={14} /></button>
        <button className="map-icon" aria-label="Reset map view" onClick={() => setCamera(initial)}><RotateCcw size={14} /></button>
      </div>
    </div>
    {nodes.length > 0 && <label className="map-picker">Open a checkpoint
      <select aria-label="Open map checkpoint" value="" onChange={e => { if (e.target.value) inspect(e.target.value) }}>
        <option value="">Choose a checkpoint</option>
        {[...nodes].reverse().map(n => <option key={n.entry.id} value={n.entry.id}>{new Date(n.entry.createdAt).toLocaleString()}</option>)}
      </select>
    </label>}
    {nodes.length > 0 && <p className="map-hint">Drag to rotate · Select a bright point{(data?.entries.length ?? 0) > nodes.length ? ' · Latest 80 shown' : ''}</p>}
  </aside>
}
