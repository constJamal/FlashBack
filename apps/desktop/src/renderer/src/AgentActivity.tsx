import type { AgentView, RestoreChoice, RestoreOutcome } from '../../shared/contracts'
import { SelectiveRewind } from './SelectiveRewind'

type Props = {
  agent: AgentView; busy: boolean; time: string; setTime: (value: string) => void
  inspect: (id: string | null) => void; preview: (choice: RestoreChoice) => void
  onSelectiveResult: (result: RestoreOutcome) => void
}
const date = (value: string) => new Date(value).toLocaleString()

export function AgentActivity({ agent, busy, time, setTime, inspect, preview, onSelectiveResult }: Props) {
  const link = (id: string | null, label: string) => <button className="quiet-button" disabled={busy || !id} onClick={() => inspect(id)}>{label}</button>
  function timePreview() {
    const parsed = new Date(time)
    if (Number.isFinite(parsed.getTime())) preview({ kind: 'time', at: parsed.toISOString() })
  }
  return <section className="activity-page" aria-label="Agent activity">
    <h2>Agent activity</h2>
    <p>Recorded agent sessions and changes. Available prompt context is encrypted locally.</p>
    <p>Codex and Claude Code support hook capture. Other agents can use file watching through flashback run. Cursor and Antigravity are unsupported for hook capture.</p>
    {agent.sessions.length === 0 && <p>No sessions recorded for this project yet.</p>}
    {[...agent.sessions].reverse().map(session => <article className="activity-card" key={session.id}>
      <div className="activity-heading"><div><h3>{session.id.startsWith('claude:') ? 'Claude Code' : 'Codex'} session · {date(session.startedAt)}</h3><p>{session.endedAt ? 'Ended' : 'Open'} · {session.turns.length} turns</p></div>
        <button className="quiet-button" disabled={busy || !session.endedAt || !session.turns.length || session.turns.some(t => t.status !== 'complete')}
          onClick={() => preview({ kind: 'session', id: session.id })}>Preview session rewind</button>
      </div>
      {[...session.turns].reverse().map(turn => <div className="activity-turn" key={turn.id}>
        <div className="activity-heading"><div><strong>Turn · {date(turn.startedAt)}</strong><p>{turn.status} · {turn.changedFiles === null ? 'File count unavailable' : turn.changedFiles + ' changed files'}</p></div>
          <button className="quiet-button" disabled={busy || turn.status !== 'complete'} onClick={() => preview({ kind: 'turn', id: turn.id })}>Preview turn rewind</button>
        </div>
        {turn.prompt && <p>{turn.prompt}</p>}
        {turn.reasons.map(reason => <p className="activity-warning" key={reason}>{reason}</p>)}
        {turn.status === 'complete' && <SelectiveRewind turn={turn.id} busy={busy} onResult={onSelectiveResult} />}
        <div className="activity-links">{link(turn.before, 'Before turn')}{link(turn.after, 'After turn')}</div>
        {turn.actions.length > 0 && <details><summary>{turn.actions.length} actions</summary>
          {turn.actions.map(action => <div className="activity-action" key={action.id}><span>{action.tool ?? 'Tool action'} · {action.id}</span>
            <div className="activity-links">{link(action.before, 'Before action')}{link(action.after, 'After action')}</div></div>)}
        </details>}
      </div>)}
    </article>)}
    {agent.unknown.length > 0 && <section className="activity-card"><h3>Source unknown</h3>
      {[...agent.unknown].reverse().map(item => <div className="activity-heading" key={item.checkpoint}>
        <span>{date(item.at)} · {item.files} changed files</span>{link(item.checkpoint, 'Inspect checkpoint')}
      </div>)}
    </section>}
    <section className="activity-card"><h3>Restore by time</h3><p>Choose the latest checkpoint at or before this time.</p>
      <div className="activity-links"><input aria-label="Restore time" type="datetime-local" value={time} onChange={e => setTime(e.target.value)} />
      <button className="quiet-button" disabled={busy || !time} onClick={timePreview}>Preview time restore</button></div>
    </section>
  </section>
}
