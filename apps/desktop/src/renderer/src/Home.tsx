import { useState } from 'react'
import { ArrowUpRight } from 'lucide-react'
import type { AgentView, Project, RestoreOutcome } from '../../shared/contracts'
import { SelectiveRewind } from './SelectiveRewind'
import { ProtectionPanel } from './ProtectionPanel'
import { testedVersions } from '../../../../../packages/adapters/src/versions'
import { ProjectMap } from './ProjectMap'

export function Home({ project, agent, busy, choose, manage, onResult, revision, inspect, openHistory }: {
  project: Project | null; agent: AgentView; busy: boolean; choose: () => void; manage: () => void;
  onResult: (r: RestoreOutcome) => void; revision: string; inspect: (id: string) => void; openHistory: () => void
}) {
  const [test, setTest] = useState<'idle' | 'running' | 'passed' | 'waiting' | 'failed'>('idle')
  async function check() {
    setTest('running')
    try {
      const result = await window.flashback.testConnection()
      setTest(result.state === 'verified' ? 'passed' : result.state === 'waiting' ? 'waiting' : 'failed')
    } catch { setTest('failed') }
  }
  const turns = agent.sessions.flatMap(s => s.turns.map(t => ({ ...t, session: s.id }))).reverse()
  return <section className="home-page" aria-label="Home">
    <div className="home-layout"><div className="home-main">
    <div className="home-intro"><h2>{project ? project.name : 'Open a project'}</h2>
      <p>{project ? 'Review changes and return to an earlier checkpoint.' : 'Choose a project folder to start keeping its history.'}</p>
      <div className="home-actions">
        {project ? <>
          <button className="primary-button" disabled={busy} onClick={openHistory}>View history <ArrowUpRight size={14} /></button>
          <button className="quiet-button" disabled={busy} onClick={choose}>Change project folder</button>
        </> : <button className="primary-button" disabled={busy} onClick={choose}>Choose project folder <ArrowUpRight size={14} /></button>}
      </div>
      {project && <p className="project-path" data-testid="project-path">{project.path}</p>}
    </div>
    {(!project || agent.state === 'disconnected' || (agent.protection !== 'verified' && test !== 'passed')) && <section className="home-guide" aria-label="First-run guide">
      <h3>Get started</h3><ol>
        <li>Choose project {project && '· Done'}</li>
        <li>Connect agent {project && agent.state !== 'disconnected' && '· Connected'}</li>
        <li>Test connection <button className="quiet-button" disabled={!project || agent.state === 'disconnected' || test === 'running'} onClick={() => void check()}>Test connection</button></li>
      </ol>
      {test === 'passed' && <p role="status">Connection verified with a captured turn.</p>}
      {test === 'waiting' && <p role="status">Not fully protected. Run a small agent edit, then test again.</p>}
      {test === 'failed' && <p role="alert">Not fully protected. Check the agent version and reconnect the hooks.</p>}
      <small>Tested versions · Codex {testedVersions.codex.join(', ')} · Claude Code {testedVersions.claude.join(', ')}</small>
    </section>}
    {project && <>
      <section className="home-section"><h3>Recent changes</h3>
        {!turns.length && <p>No agent changes recorded yet. Connect an agent to capture its edits automatically.</p>}
        {turns.slice(0, 20).map(t => <article key={t.session + ':' + t.id} className="activity-card">
          <p>{t.prompt || 'Prompt unavailable'}</p><small>{new Date(t.startedAt).toLocaleString()} · {t.status}</small>
          {t.status === 'complete' && <SelectiveRewind turn={t.id} busy={busy} simple onResult={onResult} />}
        </article>)}
      </section>
      <ProtectionPanel project={project.path} compact manage={manage} />
    </>}
    </div><ProjectMap key={project?.path ?? 'empty'} project={project?.path ?? null} revision={revision} inspect={inspect} openHistory={openHistory} /></div>
  </section>
}
