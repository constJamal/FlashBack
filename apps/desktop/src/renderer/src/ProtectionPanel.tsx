import { useEffect, useState } from 'react'
import type { KeepView, ProtectionView, RestoreView } from '../../shared/contracts'

const line = (s: string) => s.replace(/\r\n$|\r$|\n$/, '') + (s.endsWith('\r\n') ? '  [CRLF]' : s.endsWith('\n') ? '  [LF]' : s.endsWith('\r') ? '  [CR]' : '')

export function ProtectionPanel({ project, compact = false, manage }: { project: string | undefined; compact?: boolean; manage?: () => void }) {
  const [view, setView] = useState<ProtectionView>()
  const [name, setName] = useState('')
  const [start, setStart] = useState('')
  const [url, setUrl] = useState('http://localhost:3000')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [keep, setKeep] = useState<KeepView | null>(null)
  const [undo, setUndo] = useState<RestoreView | null>(null)
  useEffect(() => {
    if (!project) { setView(undefined); return }
    let live = true
    const refresh = () => { void window.flashback.protectionState().then(v => { if (live) setView(v) }).catch(() => {}) }
    refresh()
    const timer = setInterval(refresh, 2000)
    return () => { live = false; clearInterval(timer) }
  }, [project])
  async function run(job: () => Promise<ProtectionView>) {
    setBusy(true); setError('')
    try { setView(await job()) } catch (e) { setError(e instanceof Error ? e.message : 'Could not update protection.') }
    finally { setBusy(false) }
  }
  async function search(turn: string) {
    setBusy(true); setError(''); setKeep(null); setUndo(null)
    try { setKeep(await window.flashback.keepSearch(turn)) }
    catch (e) { setError(e instanceof Error ? e.message : 'Search failed. No files were changed.') }
    finally { setBusy(false) }
  }
  async function apply() {
    if (!keep) return
    setBusy(true); setError('')
    try { await window.flashback.keepConfirm(keep.token); setKeep(null) }
    catch (e) { setKeep(null); setError(e instanceof Error ? e.message : 'Check restore recovery before continuing.') }
    finally { setBusy(false) }
  }
  async function previewUndo() {
    setBusy(true); setError('')
    try { setUndo(await window.flashback.previewUndo()) } catch { setError('Undo is unavailable. Check restore history.') }
    finally { setBusy(false) }
  }
  async function confirmUndo() {
    if (!undo) return
    setBusy(true)
    try { await window.flashback.confirmRestore(undo.token); setUndo(null) }
    catch { setError('Undo could not finish. Check restore recovery.'); setUndo(null) }
    finally { setBusy(false) }
  }
  return <section className="activity-page" aria-label="Protected actions">
    <h2>Keep this working</h2>
    {!compact && <><p>Record an action in a local web app and choose its visible success message. Use test data. Replays perform real actions.</p>
    <p>A temporary copy is not a sandbox. Your app server may still contact external services. Local test data may differ between runs.</p></>}
    {!project && <p>Choose a project first.</p>}
    {compact && <button className="quiet-button" onClick={manage}>Keep this working</button>}
    {!compact && project && !view?.recording && <form onSubmit={e => { e.preventDefault(); void run(() => window.flashback.protectionStart({ name, start, url })) }}>
      <p><label>Action name <input required maxLength={120} value={name} onChange={e => setName(e.target.value)} /></label></p>
      <p><label>Start command <input required maxLength={2048} value={start} onChange={e => setStart(e.target.value)} placeholder="npm run dev" /></label></p>
      <p><label>Local address <input required type="url" value={url} onChange={e => setUrl(e.target.value)} /></label></p>
      <button className="primary-button" disabled={busy || view?.busy}>Record action</button>
    </form>}
    {view?.recording && <div>
      <p>Perform the action in the test window. Alt-click its success message, then return here.</p>
      <button className="primary-button" disabled={busy || !view.selected} onClick={() => void run(() => window.flashback.protectionSave())}>Protect</button>
      <button className="quiet-button" disabled={busy} onClick={() => void run(() => window.flashback.protectionCancel())}>Cancel</button>
    </div>}
    {view?.message && <p role="status">{view.message}</p>}
    {error && <p role="alert">{error}</p>}
    {view?.checks.map(c => <article className="activity-card" key={c.id}>
      <h3>{c.name}</h3>
      <p>{c.last ? c.last.state === 'passed' ? 'Passed' : c.last.state + ' · ' + c.last.attribution : 'Baseline passed'}</p>
      {c.last?.state === 'failed' && c.last.attribution === 'turn' && <button className="quiet-button"
        disabled={busy || view.busy || Boolean(keep)} onClick={() => void search(c.last!.turn)}>Fix · Keep Both</button>}
      {!compact && <button className="quiet-button" disabled={busy || view.busy} onClick={() => void run(() => window.flashback.protectionRemove(c.id))}>Remove protection</button>}
    </article>)}
    {keep && <section className="activity-card" aria-label="Keep Both preview">
      <h3>Review the proposed fix</h3>
      <p>{keep.wholeTurn ? 'Whole-turn fallback. The new feature changes from this turn would be removed.' :
        'This is the smallest passing removal found within the search limit.'} A clean change can still break dependencies.</p>
      {keep.files.map(f => <section key={f.path}><h4>{f.path}</h4>
        <p>Before {f.before?.hash ?? 'absent'} · After {f.after?.hash ?? 'absent'}</p>
        {f.diff ? <div className="keep-diff">{f.diff.filter(r => r.kind !== 'equal').map((r, i) => <div key={i}>
          {r.left !== null && <pre>− {r.left} {line(r.before)}</pre>}
          {r.right !== null && <pre>+ {r.right} {line(r.after)}</pre>}
        </div>)}</div> : <><p>Before ({f.before?.format ?? 'absent'})</p><pre>{f.before?.text}</pre>
          <p>After ({f.after?.format ?? 'absent'})</p><pre>{f.after?.text}</pre></>}
      </section>)}
      <button className="primary-button" disabled={busy} onClick={() => void apply()}>Confirm fix</button>
      <button className="quiet-button" disabled={busy} onClick={() => { setKeep(null); void window.flashback.keepCancel() }}>Cancel</button>
    </section>}
    {view?.message.startsWith('Passed your ') && <button className="quiet-button" disabled={busy} onClick={() => void previewUndo()}>Preview undo fix</button>}
    {undo && <section className="activity-card"><h3>Undo preview</h3>
      {undo.operations.map(op => <p key={op.path}>{op.action} · {op.path}</p>)}
      {undo.warnings.map((w, i) => <p key={i}>{w.path} · {w.reason}</p>)}
      <button className="primary-button" disabled={busy || undo.warnings.length > 0} onClick={() => void confirmUndo()}>Confirm undo</button>
      <button className="quiet-button" onClick={() => setUndo(null)}>Cancel</button>
    </section>}
  </section>
}
