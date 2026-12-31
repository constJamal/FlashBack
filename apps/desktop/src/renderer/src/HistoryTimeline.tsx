import { useCallback, useEffect, useState } from 'react'
import type { AgentView, FlashbackApi, RestoreChoice } from '../../shared/contracts'
import { GraphTimeline } from './GraphTimeline'
import { GraphTimeline3D } from './GraphTimeline3D'

type Timeline = Awaited<ReturnType<FlashbackApi['timeline']>>
type GraphView = '2d' | '3d' | 'list'
function savedView(): GraphView {
  try { const value = localStorage.getItem('flashback.timeline.view'); return value === '3d' || value === 'list' ? value : '2d' }
  catch { return '2d' }
}
export function HistoryTimeline({ revision, selected, select, disabled, agent, preview }: {
  revision: string; selected: string | null; select: (id: string) => void; disabled: boolean
  agent: AgentView; preview: (choice: RestoreChoice) => void
}) {
  const [data, setData] = useState<Timeline | null>(null)
  const [error, setError] = useState(false)
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(100)
  const [branch, setBranch] = useState('')
  const [rename, setRename] = useState<string | null>(null)
  const [branchName, setBranchName] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [branchError, setBranchError] = useState('')
  const [graphView, setGraphView] = useState<GraphView>(savedView)
  useEffect(() => { try { localStorage.setItem('flashback.timeline.view', graphView) } catch { /* Preferences are optional. */ } }, [graphView])
  const [fallbackMessage, setFallbackMessage] = useState(false)
  const [source, setSource] = useState('')
  const [session, setSession] = useState('')
  const [turn, setTurn] = useState('')
  const fallback = useCallback(() => { setGraphView('2d'); setFallbackMessage(true) }, [])
  useEffect(() => {
    let live = true
    setError(false)
    void window.flashback.timeline().then(value => { if (live) setData(value) }).catch(() => { if (live) setError(true) })
    return () => { live = false }
  }, [revision, refresh])
  const selectedBranch = data?.branches.find(b => b.id === branch)
  const ancestry = new Set<string>()
  if (selectedBranch && data) {
    const byId = new Map(data.entries.map(e => [e.id, e]))
    let cursor: string | null = selectedBranch.head
    while (cursor && !ancestry.has(cursor)) { ancestry.add(cursor); cursor = byId.get(cursor)?.parent ?? null }
  }
  const entries = (data?.entries ?? []).slice().reverse().filter(entry => (!selectedBranch || ancestry.has(entry.id)) &&
    (!source || (source === 'claude' ? entry.contexts.some(c => c.session.startsWith('claude:')) :
      source === 'codex' ? entry.contexts.some(c => !c.session.startsWith('claude:')) : entry.source === source)) &&
    (!session || entry.contexts.some(c => c.session === session)) &&
    (!turn || entry.contexts.some(c => c.session === session && c.turn === turn)) &&
    [entry.id, entry.createdAt, entry.source, entry.status, entry.incomplete ? 'incomplete' : '', ...entry.contexts.flatMap(c => [c.session, c.turn ?? '', c.action ?? ''])]
      .join(' ').toLowerCase().includes(query.toLowerCase()))
  async function saveName() {
    if (!rename) return
    try { await window.flashback.renameBranch(rename, branchName.trim()); setRename(null); setBranchError(''); setRefresh(n => n + 1) }
    catch { setBranchError('Could not rename the branch. Use a unique name up to 80 characters.') }
  }
  return <>
    <div className="list-toolbar"><span>Checkpoints</span><span className="count">{data?.entries.length ?? 0}</span></div>
    {!!data?.branches.length && <div className="branch-controls">
      <label>Flashback branch <select aria-label="Flashback branch" value={branch} onChange={e => { setBranch(e.target.value); setRename(null) }}>
        <option value="">All branches</option>{data.branches.map(b => <option key={b.id} value={b.id}>{b.name}{b.active ? ' · Active' : ''}</option>)}
      </select></label>
      {selectedBranch && <><p>{selectedBranch.from ? 'Started from ' + selectedBranch.from.slice(0, 8) : 'Original history'}</p>
        <button className="quiet-button" onClick={() => { setRename(selectedBranch.id); setBranchName(selectedBranch.name) }}>Rename branch</button></>}
      {rename && <form onSubmit={e => { e.preventDefault(); void saveName() }}>
        <input aria-label="Branch name" maxLength={80} value={branchName} onChange={e => setBranchName(e.target.value)} />
        <button className="quiet-button" type="submit">Save name</button><button className="quiet-button" type="button" onClick={() => setRename(null)}>Cancel</button>
      </form>}
      {branchError && <p role="alert">{branchError}</p>}
    </div>}
    <input className="history-search" aria-label="Filter history" placeholder="Filter history" value={query} onChange={e => { setQuery(e.target.value); setLimit(100) }} />
    <div className="history-filters">
      <label>Source <select aria-label="History source" value={source} onChange={e => { setSource(e.target.value); setSession(''); setTurn('') }}>
        <option value="">All sources</option><option value="manual">Manual</option><option value="unknown">Unknown</option>
        <option value="codex">Codex</option><option value="claude">Claude Code</option>
      </select></label>
      <label>Session <select aria-label="History session" value={session} onChange={e => { setSession(e.target.value); setTurn('') }}>
        <option value="">All sessions</option>{agent.sessions.map(s => <option key={s.id} value={s.id}>{s.id}</option>)}
      </select></label>
      <label>Turn <select aria-label="History turn" value={turn} disabled={!session} onChange={e => setTurn(e.target.value)}>
        <option value="">All turns</option>{agent.sessions.find(s => s.id === session)?.turns.map(t => <option key={t.id} value={t.id}>{new Date(t.startedAt).toLocaleString()} · {t.status}</option>)}
      </select></label>
    </div>
    {session && (() => {
      const s = agent.sessions.find(item => item.id === session), t = s?.turns.find(item => item.id === turn)
      if (!s) return null
      return <div className="activity-links">
        <button className="quiet-button" disabled={disabled || !s.endedAt || !s.turns.length || s.turns.some(t => t.status !== 'complete')}
          onClick={() => preview({ kind: 'session', id: s.id })}>Preview session rewind</button>
        {t && <><button className="quiet-button" disabled={disabled || t.status !== 'complete'} onClick={() => preview({ kind: 'turn', id: t.id })}>Preview turn rewind</button>
          <button className="quiet-button" disabled={!t.before} onClick={() => select(t.before!)}>Before turn</button>
          <button className="quiet-button" disabled={!t.after} onClick={() => select(t.after!)}>After turn</button>
          <span>{t.actions.length} actions · {t.status}</span></>}
      </div>
    })()}
    <div className="graph-controls" aria-label="History display">
      <button aria-pressed={graphView === '2d'} onClick={() => { setGraphView('2d'); setFallbackMessage(false) }}>2D graph</button>
      <button aria-pressed={graphView === '3d'} onClick={() => { setGraphView('3d'); setFallbackMessage(false) }}>3D graph</button>
      <button aria-pressed={graphView === 'list'} onClick={() => setGraphView('list')}>List</button>
    </div>
    {fallbackMessage && <p role="status">3D rendering is unavailable. Showing the 2D timeline.</p>}
    {graphView === '2d' && data && entries.length > 0 && <GraphTimeline history={data} selected={selected} select={select} visible={new Set(entries.map(e => e.id))} />}
    {graphView === '3d' && data && entries.length > 0 && <GraphTimeline3D history={data} selected={selected} select={select} fallback={fallback} visible={new Set(entries.map(e => e.id))} />}
    {error ? <p role="alert">History could not be loaded.</p> : !data ? <p aria-live="polite">Loading history…</p> :
      entries.length === 0 ? <div className="list-empty"><span className="empty-line" /><p>{query ? 'No matching checkpoints' : 'No checkpoints yet'}</p><span>Your saved checkpoints will appear here.</span></div> :
      <div>{entries.slice(0, limit).map(entry => <button key={entry.id} disabled={disabled} className={'timeline-item' + (selected === entry.id ? ' selected' : '')}
        aria-pressed={selected === entry.id} onClick={() => select(entry.id)}>
        <span>{new Date(entry.createdAt).toLocaleString()}{data?.cursor === entry.id ? ' · Working position' : ''}</span>
        <small>{entry.changedFiles === null ? 'Changes unknown' : entry.changedFiles + ' files changed'} · {entry.fileCount} files total · {entry.status}</small>
        <small>{entry.source === 'agent' ? entry.contexts[0]?.session + ' / ' + (entry.contexts[0]?.turn ?? 'session') : entry.source === 'unknown' ? 'Source unknown' : entry.source}
          {entry.incomplete ? ' · Incomplete capture' : ''}{entry.parentState === 'missing' || entry.parentState === 'unknown' ? ' · Parent unknown' : ''}</small>
      </button>)}
      {entries.length > limit && <button className="quiet-button" onClick={() => setLimit(n => n + 100)}>Show older checkpoints</button>}</div>}
    {!!data?.events.length && <details className="timeline-events"><summary>Restore activity</summary>
      {data.events.slice().reverse().map(e => <p key={e.id}>{e.kind} · {e.createdAt ? new Date(e.createdAt).toLocaleString() : 'Time unknown'}</p>)}
    </details>}
  </>
}
