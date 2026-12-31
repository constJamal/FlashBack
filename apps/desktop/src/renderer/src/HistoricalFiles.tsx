import { useEffect, useMemo, useState } from 'react'
import type { HistoricalTree, TreeFile } from '../../../../../packages/core/src/history/tree'
import type { CheckpointSummary } from '../../shared/contracts'
import { FileViewer } from './FileViewer'
import { ProjectStructure } from './ProjectStructure'

type Node = { name: string; path: string; children: Map<string, Node>; file?: TreeFile }
function makeTree(files: TreeFile[]) {
  const root = new Map<string, Node>()
  for (const file of files) {
    const parts = file.path.split('/')
    if (parts.length > 64) continue
    let children = root, path = ''
    for (const name of parts) {
      path = path ? path + '/' + name : name
      let node = children.get(name)
      if (!node) { node = { name, path, children: new Map() }; children.set(name, node) }
      children = node.children
      if (path === file.path) node.file = file
    }
  }
  return root
}
export function HistoricalFiles({ checkpoint, restore, onSelect, checkpoints }: {
  checkpoint: string; restore: (path: string) => void; onSelect?: (path: string) => void; checkpoints: CheckpointSummary[]
}) {
  const [tree, setTree] = useState<HistoricalTree | null>(null)
  const [error, setError] = useState(false)
  const [unchanged, setUnchanged] = useState(false)
  const [structure, setStructure] = useState(false)
  const [limit, setLimit] = useState(500)
  const [selected, setSelected] = useState<string | null>(null)
  useEffect(() => {
    let active = true
    void window.flashback.historicalTree(checkpoint).then(value => {
      if (active) { setTree(value); const first = value.files.find(f => f.kind !== 'deleted' && f.kind !== 'excluded'); if (first) { setSelected(first.path); onSelect?.(first.path) } }
    }).catch(() => { if (active) setError(true) })
    return () => { active = false }
  }, [checkpoint, onSelect])
  const visibleFiles = useMemo(() => (tree?.files ?? []).filter(f => unchanged || f.kind !== 'unchanged'), [tree, unchanged])
  const nodes = useMemo(() => makeTree(visibleFiles.slice(0, limit)), [visibleFiles, limit])
  const file = tree?.files.find(f => f.path === selected)
  function renderNodes(children: Map<string, Node>): React.ReactNode {
    return [...children.values()].sort((a, b) => Number(b.children.size > 0) - Number(a.children.size > 0) || a.name.localeCompare(b.name)).map(node =>
      node.children.size ? <details key={node.path} className="tree-folder"><summary>{node.name}</summary><div>{renderNodes(node.children)}</div></details> :
        <button key={node.path} className={'tree-file' + (selected === node.path ? ' selected' : '')} aria-pressed={selected === node.path}
          onClick={() => { setSelected(node.path); onSelect?.(node.path) }}>
          <span>{node.name}</span><small>{node.file?.kind}</small>
        </button>)
  }
  return <section className="historical-files" aria-label="Historical files">
    <h3>Historical files</h3>
    {error ? <p role="alert">This file tree could not be read.</p> : !tree ? <p aria-live="polite">Loading file tree…</p> : <>
      {!tree.parentKnown && <p>Parent unavailable. Changes are unknown.</p>}
      <label><input type="checkbox" checked={unchanged} onChange={e => setUnchanged(e.target.checked)} /> Show unchanged files</label>
      <div className="graph-controls"><button aria-pressed={!structure} onClick={() => setStructure(false)}>File tree</button>
        <button aria-pressed={structure} onClick={() => setStructure(true)}>3D structure</button></div>
      {structure ? <ProjectStructure files={visibleFiles} selected={selected}
        select={path => { setSelected(path); onSelect?.(path) }} /> :
        nodes.size ? <div className="tree-root">{renderNodes(nodes)}</div> : <p>No changed files to show.</p>}
      {!structure && visibleFiles.length > limit && <button className="quiet-button" onClick={() => setLimit(n => n + 500)}>Show more files</button>}
      {file && <div className="tree-selection"><strong>{file.path}</strong><p>{file.type} · {file.size === null ? 'Size unavailable' : file.size + ' bytes'} · {file.kind}</p>
        {file.reason && <p>{file.reason}</p>}
        {!['deleted', 'excluded'].includes(file.kind) && file.size !== null && <button className="quiet-button" onClick={() => restore(file.path)}>Preview file restore</button>}
      </div>}
      {file && file.kind !== 'excluded' && file.size !== null && <FileViewer key={checkpoint + ':' + file.path} checkpoint={checkpoint} path={file.path} checkpoints={checkpoints} />}
      {tree.warnings.length > 0 && <details><summary>Skipped files and folders</summary>{tree.warnings.map(w => <p key={w.path}>{w.path}: {w.reason}</p>)}</details>}
    </>}
  </section>
}
