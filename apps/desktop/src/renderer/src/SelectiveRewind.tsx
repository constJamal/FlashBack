import { useState } from 'react'
import type { SelectiveView, RestoreOutcome } from '../../shared/contracts'
import type { Resolution } from '../../../../../packages/core/src/selective/preview'

export function SelectiveRewind({ turn, busy, onResult, simple = false }: { turn: string; busy: boolean; onResult: (result: RestoreOutcome) => void; simple?: boolean }) {
  const [view, setView] = useState<SelectiveView | null>(null)
  const [choices, setChoices] = useState<Resolution[]>([])
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<string | null>(null)
  const [text, setText] = useState('')
  async function preview(next: Resolution[]) {
    setWorking(true); setError('')
    try { setView(await window.flashback.previewSelective(turn, next)); setChoices(next); setEditing(null) }
    catch { setView(null); setError('Preview unavailable. Check capture completeness and project access.') }
    finally { setWorking(false) }
  }
  function resolve(path: string, choice: Resolution) {
    void preview([...choices.filter(c => c.path !== path), choice])
  }
  async function confirm() {
    if (!view) return
    setWorking(true); setError('')
    try { const result = await window.flashback.confirmSelective(view.token); onResult(result); setView(null); setChoices([]) }
    catch { setView(null); setError('Selective rewind could not finish. Check recovery status and create a new preview.') }
    finally { setWorking(false) }
  }
  return <div className="selective-rewind">
    <button className="quiet-button" disabled={busy || working} onClick={() => { setChoices([]); void preview([]) }}>{simple ? 'Undo this' : 'Preview selective rewind'}</button>
    {error && <p role="alert">{error}</p>}
    {view && <section className="restore-preview" aria-label="Selective rewind preview">
      <h3>{simple ? 'Review undo' : 'Selective rewind preview'}</h3><p>{simple ? 'Later edits may depend on this change. Review the result and run your checks after undoing.' : view.warning}</p>
      {view.rows.map(row => <div key={row.path} className="activity-card">
        <p><strong>{row.path}</strong> · {row.state}</p>{row.reason && <p className="activity-warning">{simple && row.state === 'conflict'
          ? 'This file changed again. Restoring earlier can remove later edits.' : row.reason}</p>}
        {row.currentText != null && <details><summary>Current content</summary><pre>{row.currentText}</pre></details>}
        {row.proposedText != null && <details><summary>Proposed content, including retained edits</summary><pre>{row.proposedText}</pre></details>}
        {row.state === 'conflict' && <div className="activity-links">
          <button disabled={working} onClick={() => resolve(row.path, { path: row.path, choice: 'keep' })}>Keep current</button>
          {row.editable && simple && <button disabled={working} onClick={() => resolve(row.path, { path: row.path, choice: 'before' })}>Restore earlier</button>}
          {row.editable && !simple && <button disabled={working} onClick={() => { setEditing(row.path); setText(row.currentText ?? '') }}>Edit resolution</button>}
        </div>}
        {editing === row.path && <div><label>Resolved text<textarea value={text} onChange={e => setText(e.target.value)} /></label>
          <button disabled={working} onClick={() => resolve(row.path, { path: row.path, choice: 'text', text })}>Review resolution</button>
          <button onClick={() => setEditing(null)}>Cancel edit</button></div>}
      </div>)}
      <button className="primary-button" disabled={busy || working || !!editing || view.rows.some(r => r.state === 'conflict') || !view.rows.some(r => r.state === 'merged')} onClick={confirm}>Confirm selective rewind</button>
      <button className="quiet-button" disabled={working} onClick={() => { setView(null); setChoices([]); setEditing(null) }}>Cancel preview</button>
    </section>}
  </div>
}
