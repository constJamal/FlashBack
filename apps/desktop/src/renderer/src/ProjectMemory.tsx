import { useEffect, useState } from 'react'
import type { MemoryView, MemoryNotes } from '../../../../../packages/core/src/memory/project-memory'

const files = ['context.md', 'progress.md', 'decisions.md'] as const
type File = typeof files[number]
const labels: Record<File, string> = { 'context.md': 'Context', 'progress.md': 'Progress', 'decisions.md': 'Decisions' }

export function ProjectMemory() {
  const [view, setView] = useState<MemoryView | null>(null)
  const [file, setFile] = useState<File>('context.md')
  const [draft, setDraft] = useState<MemoryNotes | null>(null)
  const [base, setBase] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const editing = draft !== null
  useEffect(() => {
    let live = true
    const refresh = () => { void window.flashback.projectMemory().then(v => { if (live) { setView(v); setError('') } })
      .catch(() => { if (live) setError('Memory could not be opened. Check vault access and restore recovery.') }) }
    refresh()
    const timer = setInterval(() => { if (!editing) refresh() }, 15000)
    return () => { live = false; clearInterval(timer) }
  }, [editing])
  async function save() {
    if (!draft) return
    setBusy(true); setError(''); setMessage('')
    try {
      setView(await window.flashback.editProjectMemory({ checkpoint: base, notes: draft }))
      setDraft(null); setMessage('Notes saved.')
    } catch { setError('Notes could not be saved. The checkpoint may have changed. Cancel and reload before editing again.') }
    finally { setBusy(false) }
  }
  async function beginEdit() {
    setBusy(true); setError(''); setMessage('')
    try {
      const fresh = await window.flashback.projectMemory()
      setView(fresh); setBase(fresh.checkpoint); setDraft({ ...fresh.notes })
    } catch { setError('Memory could not be refreshed. Try again before editing.') }
    finally { setBusy(false) }
  }
  async function exportFiles() {
    setBusy(true); setError(''); setMessage('')
    try { if (await window.flashback.exportProjectMemory()) setMessage('Markdown files exported to a new folder.') }
    catch { setError('Export failed. Choose a folder outside the project and vault, with write access.') }
    finally { setBusy(false) }
  }
  return <section className="memory-page" aria-label="Project memory">
    <h2>Project memory</h2>
    <p>Flashback keeps these linked notes up to date with your checkpoints.</p>
    {error && <p role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    {!view && !error && <p>Loading memory…</p>}
    {view && <>
      <label className="memory-share"><input type="checkbox" checked={view.share} disabled={busy || editing} onChange={e => {
        const share = e.target.checked
        setBusy(true); setError('')
        void window.flashback.shareProjectMemory(share).then(setView).catch(() => setError('Could not update sharing.'))
          .finally(() => setBusy(false))
      }} /> Share a summary with connected Codex and Claude Code chats</label>
      <p className="memory-privacy">Shared notes may be sent to your agent’s model provider. Review them before sharing.</p>
      <div className="memory-files" aria-label="Memory files">{files.map(f =>
        <button key={f} className={file === f ? 'selected' : ''} aria-pressed={file === f} disabled={editing}
          onClick={() => { setFile(f); setMessage('') }}>{labels[f]}</button>)}</div>
      <p className="memory-filename">{file}</p>
      {editing && draft ? <form onSubmit={e => { e.preventDefault(); void save() }}>
        <label>{file === 'context.md' ? 'Project goal and notes' : 'Decisions and reasons'}
          <textarea autoFocus maxLength={8000} value={file === 'context.md' ? draft.context : draft.decisions}
            onChange={e => setDraft({ ...draft, [file === 'context.md' ? 'context' : 'decisions']: e.target.value })} /></label>
        <div className="memory-actions"><button className="primary-button" disabled={busy} type="submit">Save notes</button>
          <button className="quiet-button" type="button" disabled={busy} onClick={() => { setDraft(null); setError('') }}>Cancel</button></div>
      </form> : <>
        <pre className="memory-document">{view.documents[file]}</pre>
        {file !== 'progress.md' && <button className="quiet-button" disabled={busy} onClick={() => void beginEdit()}>Edit notes</button>}
        {file === 'progress.md' && <p>Progress is generated from recorded checkpoints.</p>}
      </>}
      <div className="memory-actions"><button className="quiet-button" disabled={busy || editing} onClick={() => void exportFiles()}>Export Markdown files</button></div>
      <small>Memory is encrypted in Flashback. Exported files are readable without encryption.</small>
    </>}
  </section>
}
