import { useMemo, useState } from 'react'
import type { TreeFile } from '../../../../../packages/core/src/history/tree'

type Item = { path: string; name: string; depth: number; file?: TreeFile; children: Map<string, Item> }

/** Read-only isometric view of recorded paths. No filesystem operations occur here. */
export function ProjectStructure({ files, selected, select }: { files: TreeFile[]; selected: string | null; select: (path: string) => void }) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [page, setPage] = useState(0)
  const root = useMemo(() => {
    const root = new Map<string, Item>()
    for (const file of files) {
      const parts = file.path.split('/')
      if (parts.length > 64) continue
      let children = root, path = ''
      for (const name of parts) {
        path = path ? path + '/' + name : name
        let item = children.get(name)
        if (!item) { item = { path, name, depth: path.split('/').length - 1, children: new Map() }; children.set(name, item) }
        if (path === file.path) item.file = file
        children = item.children
      }
    }
    return root
  }, [files])
  const items: Item[] = []
  function flatten(children: Map<string, Item>) {
    for (const item of children.values()) {
      items.push(item)
      if (!collapsed.has(item.path)) flatten(item.children)
    }
  }
  flatten(root)
  const shown = items.slice(page * 150, (page + 1) * 150)
  const positions = new Map(shown.map((item, i) => [item.path, { x: 18 + item.depth * 20, y: 20 + i * 32 }]))
  const width = Math.max(240, ...shown.map(item => 60 + item.depth * 20 + Math.min(500, item.name.length * 8)))
  function activate(item: Item) {
    if (item.children.size) {
      setCollapsed(previous => {
        const next = new Set(previous)
        if (next.has(item.path)) next.delete(item.path); else next.add(item.path)
        return next
      })
      setPage(0)
    } else if (item.file) select(item.path)
  }
  return <section aria-label="Historical project structure" className="structure-view">
    <div className="structure-scroll">
      <svg width={width} height={Math.max(50, shown.length * 32 + 25)} aria-label="Isometric project structure">
        {shown.map(item => {
          const p = positions.get(item.path)!
          const parent = positions.get(item.path.split('/').slice(0, -1).join('/'))
          return parent ? <path key={'edge-' + item.path} d={`M ${parent.x + 7} ${parent.y + 8} V ${p.y + 5} L ${p.x} ${p.y + 5}`} className="graph-edge" /> : null
        })}
        {shown.map(item => {
          const p = positions.get(item.path)!, folder = item.children.size > 0
          return <g key={item.path} role="button" tabIndex={0} aria-label={item.path + (folder ? ' folder' : ' ' + item.file?.kind)}
            aria-expanded={folder ? !collapsed.has(item.path) : undefined} aria-pressed={folder ? undefined : selected === item.path}
            onClick={() => activate(item)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(item) } }}>
            <g transform={`translate(${p.x}, ${p.y})`} className={'structure-block ' + (selected === item.path ? 'chosen' : '')}>
              <path d="M 0 0 L 8 -5 L 19 0 L 11 5 Z" className="block-top" />
              <path d="M 0 0 L 11 5 L 11 14 L 0 9 Z" className="block-front" />
              <path d="M 11 5 L 19 0 L 19 9 L 11 14 Z" className="block-side" />
            </g>
            <text x={p.x + 26} y={p.y + 8}>{item.name} {folder ? collapsed.has(item.path) ? '▸' : '▾' : '· ' + item.file?.kind}</text>
          </g>
        })}
      </svg>
    </div>
    {items.length > 150 && <div className="graph-controls">
      <button disabled={!page} onClick={() => setPage(p => p - 1)}>Earlier</button>
      <span>{page + 1} / {Math.ceil(items.length / 150)}</span>
      <button disabled={(page + 1) * 150 >= items.length} onClick={() => setPage(p => p + 1)}>Later</button>
    </div>}
  </section>
}
