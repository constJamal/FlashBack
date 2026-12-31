import { useState } from 'react'
import type { FlashbackApi } from '../../shared/contracts'

export type UpdateState = Awaited<ReturnType<FlashbackApi['checkUpdates']>>
export function ReleasePanel({ update, onUpdate }: { update: UpdateState | null; onUpdate: (value: UpdateState) => void }) {
  const [repo, setRepo] = useState(update?.repo ?? '')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  async function check(save = false) {
    setBusy(true); setMessage('')
    try {
      if (save) await window.flashback.setReleaseRepository(repo.trim())
      onUpdate(await window.flashback.checkUpdates())
      if (save) setMessage('Release source saved.')
    } catch { setMessage('Could not save or check the release source. Enter a public owner/repository.') }
    finally { setBusy(false) }
  }
  return <section className="activity-card" aria-label="Release updates">
    <h3>Release updates</h3><p>Version {update?.version ?? '…'}. Unsigned releases are downloaded manually from GitHub.</p>
    <label>Public GitHub repository <input value={repo} placeholder="owner/repository" onChange={e => setRepo(e.target.value)} /></label>
    <button className="quiet-button" disabled={busy || !repo.trim()} onClick={() => void check(true)}>Save and check</button>
    <button className="quiet-button" disabled={busy} onClick={() => void check()}>Check for updates</button>
    {update?.state === 'offline' && <p role="status">Release check unavailable. Flashback can still be used.</p>}
    {update?.state === 'current' && <p role="status">No newer release found.</p>}
    {update?.state === 'available' && <button className="quiet-button" onClick={() => void window.flashback.openRelease().catch(() => setMessage('Could not open the release page.'))}>Open release {update.latest}</button>}
    {message && <p role="status">{message}</p>}
  </section>
}
