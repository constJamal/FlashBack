import { useState } from 'react'
import type { AgentView, Project, RestoreOutcome } from '../../shared/contracts'
import { SelectiveRewind } from './SelectiveRewind'
import { ProtectionPanel } from './ProtectionPanel'
import { testedVersions } from '../../../../../packages/adapters/src/versions'

export function Home({ project, agent, busy, choose, manage, onResult }: {
  project: Project | null; agent: AgentView; busy: boolean; choose: () => void; manage: () => void;
  onResult: (r: RestoreOutcome) => void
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
    <div className="home-intro"><h2>{project ? project.name : 'Open a project'}</h2>
      <p>{project ? 'Your recent agent changes and protected actions.' : 'Choose a folder to begin. Your files stay exactly as they are.'}</p>
      <button className="primary-button" disabled={busy} onClick={choose}>{project ? 'Change project folder' : 'Choose project folder'}</button>
      {project && <p className="project-path" data-testid="project-path">{project.path}</p>}
    </div>
    {(!project || agent.state === 'disconnected' || test !== 'passed') && <section className="home-guide" aria-label="First-run guide">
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
      <section className="home-section"><h3>Recent prompts</h3>
        {!turns.length && <p>No agent turns recorded yet.</p>}
        {turns.slice(0, 20).map(t => <article key={t.session + ':' + t.id} className="activity-card">
          <p>{t.prompt || 'Prompt unavailable'}</p><small>{new Date(t.startedAt).toLocaleString()} · {t.status}</small>
          {t.status === 'complete' && <SelectiveRewind turn={t.id} busy={busy} simple onResult={onResult} />}
        </article>)}
      </section>
      <ProtectionPanel project={project.path} compact manage={manage} />
    </>}
  </section>
}
