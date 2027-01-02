import { useEffect, useState } from 'react'
import { ArrowUpRight, BookOpen, Check, Circle, Folder, History, House, Moon, Plus, SlidersHorizontal, Sun, Undo2 } from 'lucide-react'
import type { AgentView, CheckpointSummary, CleanupPreview, DiagnosticsReport, Project, RestoreChoice, RestoreOutcome, RestoreState, RestoreView, RestoreProgress } from '../../shared/contracts'
import { AgentActivity } from './AgentActivity'
import { StoragePolicySettings } from './StoragePolicySettings'
import { StorageEstimate } from './StorageEstimate'
import { HistoryTimeline } from './HistoryTimeline'
import { HistoricalFiles } from './HistoricalFiles'
import { ProtectionPanel } from './ProtectionPanel'
import { Home } from './Home'
import { ProjectMemory } from './ProjectMemory'
import { WelcomeTutorial, rememberTutorial, tutorialSeen } from './WelcomeTutorial'
import { ReleasePanel, type UpdateState } from './ReleasePanel'
import type { SavedProject } from '../../../../../packages/core/src/history/projects'

export default function App() {
  const [tutorial, setTutorial] = useState(() => !tutorialSeen())
  const [about, setAbout] = useState(false)
  const [build, setBuild] = useState<{ version: string; commit: string } | null>(null)
  useEffect(() => { void window.flashback.buildInfo().then(setBuild).catch(() => {}) }, [])
  const [updates, setUpdates] = useState<UpdateState | null>(null)
  useEffect(() => { void window.flashback.checkUpdates().then(setUpdates).catch(() => {}) }, [])
  const [savedProjects, setSavedProjects] = useState<SavedProject[]>([])
  useEffect(() => { void window.flashback.savedProjects().then(setSavedProjects).catch(() => {}) }, [])
  const [project, setProject] = useState<Project | null>(null)
  const [agent, setAgent] = useState<AgentView>({ state: 'disconnected', sessions: [], unknown: [] })
  const [restoreTime, setRestoreTime] = useState('')
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try { return localStorage.getItem('flashback.theme') === 'dark' ? 'dark' : 'light' } catch { return 'light' }
  })
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    try { localStorage.setItem('flashback.theme', theme) } catch { /* Preferences are optional. */ }
  }, [theme])
  const [view, setView] = useState<'home' | 'history' | 'memory' | 'activity' | 'diagnostics' | 'protection'>('home')
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [estimateReady, setEstimateReady] = useState(false)
  const [estimateRevision, setEstimateRevision] = useState(0)
  const [checking, setChecking] = useState(false)
  const [report, setReport] = useState<DiagnosticsReport | null>(null)
  const [checkError, setCheckError] = useState('')
  const [error, setError] = useState('')
  const [capture, setCapture] = useState<{ status: 'complete' | 'complete-with-warnings'; skipped: Array<{ path: string; reason: string }> } | null>(null)
  const [checkpoints, setCheckpoints] = useState<CheckpointSummary[]>([])
  const [selectedCheckpoint, setSelectedCheckpoint] = useState<string | null>(null)
  const [usage, setUsage] = useState<{ total: number; project: number } | null>(null)
  const [retention, setRetention] = useState('20')
  const [preview, setPreview] = useState<CleanupPreview | null>(null)
  const [cleanupMessage, setCleanupMessage] = useState('')
  const [restoreState, setRestoreState] = useState<RestoreState>({ pending: false, undo: null, events: [] })
  const [restoreView, setRestoreView] = useState<RestoreView | null>(null)
  const [outcome, setOutcome] = useState<RestoreOutcome | null>(null)
  const [progress, setProgress] = useState<RestoreProgress | null>(null)
  useEffect(() => window.flashback.onRestoreProgress(setProgress), [])
  useEffect(() => {
    if (!project) return
    let live = true
    const refresh = () => {
      void window.flashback.agentState().then(value => { if (live) setAgent(value) }).catch(() => {})
      void window.flashback.listCheckpoints().then(value => {
        if (live) setCheckpoints(previous => previous.length === value.length && previous.at(-1)?.id === value.at(-1)?.id &&
          previous.every((item, i) => item.pinned === value[i].pinned) ? previous : value)
      }).catch(() => {})
    }
    refresh()
    const timer = setInterval(refresh, 5000)
    return () => { live = false; clearInterval(timer) }
  }, [project])
  async function controlAgent(operation: 'connect' | 'pause' | 'resume' | 'disconnect', source: 'codex' | 'claude' = agent.source ?? 'codex') {
    setBusy(true); setError('')
    try { setAgent(await window.flashback.agentControl(operation, source)) }
    catch (error) { setError(error instanceof Error ? error.message : 'Could not update agent capture.') }
    finally { setBusy(false) }
  }
  async function refreshRestore() {
    setRestoreState(await window.flashback.restoreState())
  }
  async function openRestore(choice?: RestoreChoice) {
    setView('history')
    setBusy(true); setError(''); setOutcome(null); setRestoreView(null)
    try { setRestoreView(choice ? await window.flashback.previewRestore(choice) : await window.flashback.previewUndo()) }
    catch { setError('Could not prepare the preview. Check file access and checkpoint history.') }
    finally { setBusy(false) }
  }
  async function inspectCheckpoint(id: string | null) {
    if (!id) return
    setBusy(true); setError('')
    try {
      setCheckpoints(await window.flashback.listCheckpoints())
      setSelectedCheckpoint(id); setRestoreView(null); setOutcome(null); setView('history')
    } catch { setError('Could not open this checkpoint.') }
    finally { setBusy(false) }
  }
  async function applyRestore() {
    if (!restoreView) return
    setBusy(true); setError(''); setProgress({ completed: 0, total: restoreView.operations.filter(op => op.action !== 'unchanged').length })
    try {
      const result = await window.flashback.confirmRestore(restoreView.token)
      setOutcome(result); setRestoreView(null)
      await refreshRestore(); setCheckpoints(await window.flashback.listCheckpoints()); setUsage(await window.flashback.storageUsage())
    } catch { setRestoreView(null); setError('Restore could not finish. Files may have changed. Check recovery status and create a new preview.'); try { await refreshRestore() } catch { /* Keep the error visible. */ } }
    finally { setProgress(null); setBusy(false) }
  }
  async function recover() {
    setBusy(true); setError(''); setOutcome(null)
    try { setOutcome(await window.flashback.recoverRestore()); await refreshRestore() }
    catch { setError('Recovery could not finish. Check project access and available space.') }
    finally { setBusy(false) }
  }
  async function selectProject(savedId?: string) {
    setBusy(true); setError('')
    try { const selected = savedId ? await window.flashback.openSavedProject(savedId) : await window.flashback.chooseProject(); if (selected) { void window.flashback.savedProjects().then(setSavedProjects).catch(() => {}); if (selected.path !== project?.path) setEstimateReady(false); setAgent({ state: 'disconnected', sessions: [], unknown: [] }); setProject(selected); setRestoreView(null); setOutcome(null); setRestoreState({ pending: false, undo: null, events: [] }); setCapture(null); setPreview(null); setSelectedCheckpoint(null); setCheckpoints(await window.flashback.listCheckpoints()); setUsage(await window.flashback.storageUsage()); setRetention(String(await window.flashback.getRetention())); await refreshRestore() } }
    catch { setError('Could not open that folder. Check its access permissions and try again.') }
    finally { setBusy(false) }
  }
  async function saveCheckpoint() {
    setBusy(true); setError(''); setCapture(null)
    try { setCapture(await window.flashback.createCheckpoint()); setPreview(null); try { setCheckpoints(await window.flashback.listCheckpoints()); setUsage(await window.flashback.storageUsage()) } catch { setError('Checkpoint saved, but its history could not be loaded.') } }
    catch { setError('Could not save the checkpoint. Check folder access and available disk space, then try again.') }
    finally { setBusy(false) }
  }
  const inspected = checkpoints.find(item => item.id === selectedCheckpoint)
  async function togglePin(item: CheckpointSummary) {
    setBusy(true); setError('')
    try { await window.flashback.pinCheckpoint(item.id, !item.pinned); setPreview(null); setCheckpoints(await window.flashback.listCheckpoints()) }
    catch { setError('Could not update this checkpoint. Check access and try again.') }
    finally { setBusy(false) }
  }
  async function saveRetention() {
    const count = Number(retention)
    if (!/^\d+$/.test(retention) || !Number.isSafeInteger(count) || count > 100000) { setError('Enter a whole number from 0 to 100000.'); return }
    setBusy(true); setError('')
    try { await window.flashback.setRetention(count); setPreview(null) }
    catch { setError('Could not save retention settings. Check vault access.') }
    finally { setBusy(false) }
  }
  async function showCleanupPreview() {
    setBusy(true); setError(''); setCleanupMessage('')
    try { setPreview(await window.flashback.cleanupPreview()) }
    catch { setError('Could not preview cleanup. Check checkpoint data and access.') }
    finally { setBusy(false) }
  }
  async function confirmCleanup() {
    if (!preview) return
    setBusy(true); setError(''); setCleanupMessage('')
    try {
      const result = await window.flashback.confirmCleanup(preview.token)
      if (!result.cancelled) {
        setPreview(null); setSelectedCheckpoint(null)
        setCleanupMessage(`Deleted ${result.checkpoints ?? 0} checkpoints.`)
        try { setCheckpoints(await window.flashback.listCheckpoints()); setUsage(await window.flashback.storageUsage()) }
        catch { setError('Cleanup completed, but checkpoint history could not be refreshed.') }
      }
    } catch { setError('Cleanup could not finish. Preview again and check storage access.') }
    finally { setBusy(false) }
  }
  function toggleTheme() {
    const next = theme === 'dark' ? 'light' : 'dark'
    document.documentElement.dataset.theme = next; setTheme(next)
  }
  async function check() {
    setChecking(true); setCheckError(''); setReport(null)
    try { setReport(await window.flashback.runDiagnostics()) }
    catch { setCheckError('Check unavailable. Verify Windows PowerShell is available and try again.') }
    finally { setChecking(false) }
  }
  return <div className="app-shell">
    <aside className="rail">
      <div className="brand"><svg className="brand-mark" width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M5 17L11 12L17 5M11 12L19 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        <circle cx="5" cy="17" r="2.5" fill="currentColor" /><circle cx="11" cy="12" r="2.5" fill="currentColor" />
        <circle cx="17" cy="5" r="2.5" fill="currentColor" /><circle cx="19" cy="16" r="2" fill="currentColor" />
      </svg><span>Flashback</span></div>
      <div className="project-switch"><Folder size={15} /><span>{project?.name ?? 'No project'}</span><button className="icon-button" aria-label="Add project" title="Open a project folder" onClick={() => void selectProject()} disabled={busy}><Plus size={15} /></button></div>
      {savedProjects.length > 0 && <label className="saved-project-select">Saved projects
        <select aria-label="Saved projects" value={savedProjects.find(p => p.path === project?.path)?.id ?? ''} disabled={busy}
          onChange={e => { if (e.target.value) void selectProject(e.target.value) }}>
          <option value="">Choose a project</option>{savedProjects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select></label>}
      <nav aria-label="Workspace">
        <button className={view === 'home' ? 'nav-item active' : 'nav-item'} onClick={() => { setView('home'); setAdvancedOpen(false) }}><House size={16} />Home</button>
        <button className={view === 'history' ? 'nav-item active' : 'nav-item'} onClick={() => { setView('history'); setAdvancedOpen(false) }}><History size={16} />History</button>
        <button className={view === 'memory' ? 'nav-item active' : 'nav-item'} onClick={() => { setView('memory'); setAdvancedOpen(false) }}><BookOpen size={16} />Memory</button>
        <details open={advancedOpen} onToggle={e => setAdvancedOpen(e.currentTarget.open)}><summary>Advanced</summary>
          <button className={view === 'activity' ? 'nav-item active' : 'nav-item'} onClick={() => setView('activity')}><Circle size={14} />Agent activity</button>
          <button className={view === 'diagnostics' ? 'nav-item active' : 'nav-item'} onClick={() => setView('diagnostics')}><SlidersHorizontal size={16} />Diagnostics</button>
        </details>
        {view === 'protection' && <button className="nav-item active" onClick={() => setView('protection')}>Keep this working</button>}
      </nav>
      <div className="rail-bottom"><span>Desktop preview</span><button className="icon-button" aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`} title="Change appearance" onClick={toggleTheme}>{theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}</button></div>
    </aside>
    <main>
      <header className="topbar"><h1>{view === 'home' ? 'Home' : view === 'history' ? 'History' : view === 'memory' ? 'Memory' : view === 'activity' ? 'Agent activity' : view === 'protection' ? 'Keep this working' : 'Diagnostics'}</h1><div className="protection"><Circle size={6} fill="currentColor" />{agent.state === 'active' ? (agent.source === 'claude' ? 'Claude Code' : 'Codex') + ' capture active' : agent.state === 'waiting' ? 'Waiting for agent hook' : agent.state === 'incomplete' ? 'Capture incomplete' : 'Protection inactive'}</div><button className="quiet-button" onClick={() => setTutorial(true)}>Tutorial</button><button className="quiet-button" onClick={() => setAbout(!about)} aria-expanded={about}>About</button></header>
      {about && <section className="activity-card" aria-label="About Flashback"><h2>About Flashback</h2><p>Version {build?.version ?? 'unavailable'}</p><p>Commit <code>{build?.commit ?? 'unavailable'}</code></p></section>}
      {tutorial && <WelcomeTutorial close={() => { rememberTutorial(); setTutorial(false) }} />}
      {updates?.state === 'available' && <p role="status">Flashback {updates.latest} is available. <button className="quiet-button" onClick={() => setView('diagnostics')}>Review release</button></p>}
      {project && view !== 'diagnostics' && <section className="agent-controls" aria-label="Agent connection">
        <span>{agent.watching ? 'File watching · Source unknown' : (agent.source === 'claude' ? 'Claude Code' : 'Codex') + ' · ' + agent.state}
          {!agent.watching && agent.state !== 'disconnected' && agent.protection !== 'verified' && ' · Not fully protected'}</span>
        {agent.state === 'disconnected' ? <><button disabled={busy || !estimateReady} onClick={() => controlAgent('connect', 'codex')}>Connect</button>
          {agent.claudeAvailable && <button disabled={busy || !estimateReady} onClick={() => controlAgent('connect', 'claude')}>Connect Claude Code</button>}</> : <>
          <button disabled={busy} onClick={() => controlAgent(agent.state === 'paused' ? 'resume' : 'pause')}>{agent.state === 'paused' ? 'Resume' : 'Pause'}</button>
          {agent.state === 'paused' && <button disabled={busy} onClick={() => controlAgent('connect')}>Reconnect</button>}
          <button disabled={busy} onClick={() => controlAgent('disconnect')}>Disconnect</button>
        </>}
      </section>}
      {project && <div hidden={view !== 'history'}><StorageEstimate key={project.path} revision={estimateRevision} onReady={setEstimateReady} /></div>}
      {error && <p role="alert" className="error-message">{error}</p>}
      {view === 'home' ? <Home project={project} agent={agent} busy={busy || restoreState.pending} choose={() => void selectProject()} manage={() => setView('protection')}
        revision={checkpoints.map(c => c.id).join(',')} inspect={id => { if (!busy && !restoreState.pending) void inspectCheckpoint(id) }} openHistory={() => { setView('history'); setAdvancedOpen(false) }}
        onResult={result => { setOutcome(result); setView('history'); setAdvancedOpen(true); void refreshRestore() }} /> :
      view === 'memory' ? project ? <ProjectMemory key={project.path} /> : <section className="memory-page"><h2>Project memory</h2><p>Choose a project folder to see its memory.</p><button className="primary-button" onClick={() => void selectProject()}>Choose project folder</button></section> :
      view === 'protection' ? <ProtectionPanel project={project?.path} /> : view === 'activity' ? <AgentActivity agent={agent} busy={busy || !project || restoreState.pending} time={restoreTime} setTime={setRestoreTime} inspect={inspectCheckpoint} preview={openRestore}
        onSelectiveResult={result => { setOutcome(result); setView('history'); void refreshRestore(); void window.flashback.listCheckpoints().then(setCheckpoints).catch(() => {}) }} /> : view === 'history' ? <div className="history-workspace">
        <section className="history-list" aria-label="History timeline">
          {project ? <HistoryTimeline agent={agent} preview={openRestore} key={project.path + ':' + checkpoints.map(c => c.id).join(',')} revision={project.path + ':' + checkpoints.map(c => c.id).join(',')} selected={selectedCheckpoint} disabled={busy}
            select={id => { void inspectCheckpoint(id) }} /> :
            <div className="list-empty"><span className="empty-line" /><p>No project selected</p><span>Choose a folder to see its history.</span></div>}
          <div className="list-footnote">{usage && <p>Project: {usage.project} bytes · Total: {usage.total} bytes</p>}{agent.state === 'active' ? 'Automatic capture is active.' : 'Automatic history recording is not active.'}</div>
        </section>
        <section className="detail" aria-label="Change preview"><div className="detail-toolbar"><span>Changes</span><button className="quiet-button" disabled={busy || !inspected || restoreState.pending} onClick={() => inspected && openRestore({ kind: 'checkpoint', checkpoint: inspected.id })} aria-label="Restore"><Undo2 size={14} />Restore</button></div>
          <div className="empty-detail"><div className="empty-folder"><Folder size={23} strokeWidth={1.2} /></div><h2>{project ? 'Ready when you are' : 'Open a project'}</h2><p>{project ? 'Files are captured over time, not at exactly the same instant.' : 'Choose a folder to begin. Your files stay exactly as they are.'}</p><button className="primary-button" onClick={() => void selectProject()} disabled={busy}>{busy ? 'Working…' : project ? 'Change project folder' : 'Choose project folder'}<ArrowUpRight size={14} /></button>{project && <><div className="project-path" data-testid="project-path">{project.path}</div><button className="primary-button" onClick={saveCheckpoint} disabled={busy || !estimateReady}>{busy ? 'Saving…' : 'Create checkpoint'}</button></>}{capture && <div role="status"><p>{capture.status === 'complete' ? 'Complete' : 'Complete with warnings'}</p>{capture.skipped.map(item => <p key={item.path}>{item.path}: {item.reason}</p>)}</div> }{inspected && <div><button className="quiet-button" disabled={busy} onClick={() => togglePin(inspected)}>{inspected.pinned ? 'Unpin checkpoint' : 'Pin checkpoint'}</button>
  <HistoricalFiles key={inspected.id} checkpoint={inspected.id} checkpoints={checkpoints} restore={path => void openRestore({ kind: 'file', checkpoint: inspected.id, path })} />
</div>}</div>
          {project && <section className="restore-panel" aria-label="Restore controls">
            <p>Restores can change multiple files. Flashback saves a safety checkpoint first.</p>
            {restoreState.pending && <div role="alert"><p>Restore recovery is pending. Files edited since the interruption will be kept.</p><button className="quiet-button" disabled={busy} onClick={recover}>Retry recovery</button></div>}
            {restoreState.events.length > 0 && <section aria-label="Restore history"><h3>Restore history</h3>
              {[...restoreState.events].reverse().map(event => <p key={event.id}>{event.kind === 'restore' ? 'Restore' : event.kind === 'undo' ? 'Undo' : 'Redo'} · {event.createdAt ? new Date(event.createdAt).toLocaleString() : 'Time unavailable'}</p>)}
            </section>}
            {restoreState.undo && <button className="quiet-button" disabled={busy} onClick={() => openRestore()}>{restoreState.undo === 'undo' ? 'Preview undo restore' : 'Preview redo restore'}</button>}
            {restoreView && <div className="restore-preview"><h3>{restoreView.kind === 'restore' ? 'Restore preview' : restoreView.kind === 'undo' ? 'Undo preview' : 'Redo preview'}</h3>
              {restoreView.operations.map(op => <div className="file-row" key={op.path}><span>{op.path}</span><strong>{op.action}</strong></div>)}
              {restoreView.warnings.map((w, i) => <p key={i}>Warning · {w.path}: {w.reason}</p>)}
              <button className="primary-button" disabled={busy || !restoreView.operations.some(op => op.action !== 'unchanged') || (restoreView.kind !== 'restore' && restoreView.warnings.length > 0)} onClick={applyRestore}>Confirm {restoreView.kind}</button>
              <button className="quiet-button" disabled={busy} onClick={() => setRestoreView(null)}>Cancel preview</button>
            </div>}
            {progress && <p role="status">Restoring {progress.completed} of {progress.total} files…</p>}
            {outcome && <div role="status"><p>{outcome.state === 'completed' ? 'Operation completed.' : outcome.state === 'cancelled' ? 'Cancelled.' : 'Operation incomplete. Check recovery before continuing.'}</p>
              {outcome.state === 'recovery-required' && <p>{outcome.completed.length} files finished before interruption.</p>}
              {outcome.conflicts.map(path => <p key={path}>Needs attention · {path}</p>)}</div>}
          </section>}
          {project && <section className="storage-settings" aria-label="Storage settings"><label>Keep newest unpinned checkpoints <input aria-label="Retention limit" type="number" min="0" max="100000" value={retention} onChange={event => setRetention(event.target.value)} /></label><button className="quiet-button" disabled={busy} onClick={saveRetention}>Save retention</button><button className="quiet-button" disabled={busy} onClick={showCleanupPreview}>Preview cleanup</button>{preview && <div role="status"><p>Cleanup preview: {preview.remove.length} checkpoints</p><p>Pinned checkpoints and required parents are kept. Nothing has been deleted.</p>{preview.remove.map(item => <p key={item.id}>{new Date(item.createdAt).toLocaleString()} · {item.files} files · {item.size} bytes</p>)}{preview.remove.length > 0 && <button className="quiet-button" disabled={busy} onClick={confirmCleanup}>Delete previewed checkpoints</button>}</div>}{cleanupMessage && <p role="status">{cleanupMessage}</p>}</section>}
          {project && <StoragePolicySettings key={project.path} onSaved={() => { setEstimateReady(false); setEstimateRevision(n => n + 1) }} />}
          <footer className="detail-footer"><span>Local files. No AI calls.</span><span>Preview 0.1</span></footer>
        </section>
      </div> : <section className="diagnostics-page"><div className="diagnostics-heading"><div><h2>Connection check</h2><p>Test the helper connection and change detection with sample files.</p></div><button className="primary-button" disabled={checking} onClick={check}>{checking ? 'Checking…' : 'Run check'}</button></div><p className="scope-note">Uses a disposable folder. Your project is not scanned or changed.</p>
        {checking && <p role="status" className="check-pending">Checking local transport and sample files…</p>}
        {checkError && <p role="alert" className="error-message">{checkError}</p>}
        {report && <div className="check-results"><div className="check-summary"><Check size={17} /><h3>Check passed</h3></div><dl><div><dt>Helper connection</dt><dd>Current Windows user only</dd></div><div><dt>Sample files</dt><dd>{report.files} files</dd></div><div><dt>First scan</dt><dd>{report.firstScanMs.toFixed(1)} ms</dd></div><div><dt>Repeat scan</dt><dd>{report.repeatScanMs.toFixed(1)} ms</dd></div><div><dt>Changed files detected</dt><dd>{report.changedFiles}</dd></div><div><dt>Lifecycle events</dt><dd>{report.events}</dd></div><div><dt>Acknowledgment</dt><dd>Received in memory</dd></div><div><dt>Codex live connection</dt><dd>Not connected</dd></div></dl><p className="result-note">This checks the prototype, not durable protection. No checkpoints were saved.</p></div>}
        {!report && !checking && !checkError && <div className="diagnostics-idle"><span className="empty-line" /><p>No check run this session</p></div>}
        <ReleasePanel key={updates?.repo ?? ''} update={updates} onUpdate={setUpdates} />
      </section>}
    </main>
  </div>
}



