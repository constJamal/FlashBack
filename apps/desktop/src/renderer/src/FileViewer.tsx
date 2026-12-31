import { useEffect, useState } from 'react'
import type { CheckpointSummary } from '../../shared/contracts'
import type { DiffRequest, FileDiff } from '../../../../../packages/core/src/history/diff'

export function FileViewer({ checkpoint, path, checkpoints }: { checkpoint: string; path: string; checkpoints: CheckpointSummary[] }) {
  const [comparison, setComparison] = useState<DiffRequest['comparison']>('parent')
  const [other, setOther] = useState('')
  const [view, setView] = useState<'diff' | 'file' | 'side'>('diff')
  const [result, setResult] = useState<FileDiff | null>(null)
  const [error, setError] = useState(false)
  const [limit, setLimit] = useState(500)
  const choices = checkpoints.filter(c => c.id !== checkpoint)
  useEffect(() => {
    let active = true
    setResult(null); setError(false); setLimit(500)
    if (comparison === 'checkpoint' && !other) return
    void window.flashback.historyDiff({ checkpoint, path, comparison, ...(comparison === 'checkpoint' ? { other } : {}) })
      .then(value => { if (active) setResult(value) }).catch(() => { if (active) setError(true) })
    return () => { active = false }
  }, [checkpoint, path, comparison, other])
  return <section className="file-viewer" aria-label="Historical file viewer">
    <h3>File viewer</h3>
    <div className="viewer-controls">
      <label>Compare with <select aria-label="Compare with" value={comparison} onChange={e => {
        const next = e.target.value as DiffRequest['comparison']; setComparison(next)
        if (next === 'checkpoint' && !other) setOther(choices.at(-1)?.id ?? '')
      }}>
        <option value="parent">Parent checkpoint</option><option value="working">Working file</option>
        <option value="checkpoint" disabled={!choices.length}>Another checkpoint</option>
      </select></label>
      {comparison === 'checkpoint' && <label>Checkpoint <select aria-label="Comparison checkpoint" value={other} onChange={e => setOther(e.target.value)}>
        {choices.map(c => <option key={c.id} value={c.id}>{new Date(c.createdAt).toLocaleString()} · {c.id.slice(0, 8)}</option>)}
      </select></label>}
      <label>View <select aria-label="View" value={view} onChange={e => setView(e.target.value as typeof view)}>
        <option value="diff">Changes</option><option value="side">Side by side</option><option value="file">Selected version</option>
      </select></label>
    </div>
    {error ? <p role="alert">Could not compare these files.</p> : !result ? <p aria-live="polite">Loading file…</p> :
      result.state !== 'text' ? <p>{result.reason ?? 'Comparison unavailable'}{result.left ? ' · ' + result.left.size + ' bytes' : ''}{result.right ? ' / ' + result.right.size + ' bytes' : ''}</p> : <>
        <p className="viewer-info">{result.left ? result.left.encoding + ' · ' + result.left.endings : 'No left version'} → {result.right ? result.right.encoding + ' · ' + result.right.endings : 'No right version'}</p>
        {!result.rows.length && <p>Empty file or no text lines.</p>}
        <div className="code-view" tabIndex={0} aria-label="Text comparison">
          {result.rows.slice(0, limit).map((row, index) => view === 'side' ?
            <div className={'code-side ' + row.kind} key={index}><span>{row.left ?? ''}</span><pre>{row.before}</pre><span>{row.right ?? ''}</span><pre>{row.after}</pre></div> :
            view === 'file' ? (row.right !== null || !result.right && row.left !== null) &&
              <div className="code-line" key={index}><span>{row.right ?? row.left}</span><pre>{result.right ? row.after : row.before}</pre></div> :
              <div key={index} className={'code-change ' + row.kind}>
                {row.left !== null && row.kind !== 'added' && <div className="code-line"><span>{row.left}</span><pre>{row.before}</pre></div>}
                {row.right !== null && row.kind !== 'removed' && row.kind !== 'equal' && <div className="code-line"><span>{row.right}</span><pre>{row.after}</pre></div>}
              </div>)}
        </div>
        {result.rows.length > limit && <button className="quiet-button" onClick={() => setLimit(n => n + 500)}>Show more lines</button>}
      </>}
  </section>
}
