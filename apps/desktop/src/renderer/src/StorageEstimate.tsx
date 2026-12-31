import { useEffect, useState } from 'react'
import type { StorageEstimate as Estimate } from '../../shared/contracts'

const bytes = (n: number) => n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KiB' : (n / 1048576).toFixed(1) + ' MiB'

export function StorageEstimate({ revision, onReady }: { revision: number; onReady: (ready: boolean) => void }) {
  const [estimate, setEstimate] = useState<Estimate | null>(null)
  const [error, setError] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [limit, setLimit] = useState(100)
  useEffect(() => {
    let active = true
    setEstimate(null); setError(false); setLimit(100); onReady(false)
    void window.flashback.storageEstimate().then(value => {
      if (active) { setEstimate(value); onReady(true) }
    }).catch(() => { if (active) setError(true) })
    return () => { active = false }
  }, [revision, attempt, onReady])
  return <section className="storage-settings" aria-label="Checkpoint storage estimate">
    <h3>Checkpoint storage estimate</h3>
    {error ? <p role="alert">Could not estimate storage. Check project access and try again.</p> : !estimate ? <p aria-live="polite">Scanning project files…</p> : <>
      <p>{estimate.included.length} included · {estimate.excluded.length} excluded or unavailable</p>
      <p>Estimated first save · {bytes(estimate.estimatedBytes)} · Free on vault drive · {estimate.freeBytes === null ? 'Unavailable' : bytes(estimate.freeBytes)}</p>
      <p>Estimate assumes uncompressed, unique content. Excluded files cannot be restored.</p>
      {!estimate.complete && <p role="alert">Some files could not be inspected. The estimate may be incomplete.</p>}
      {estimate.freeBytes !== null && estimate.estimatedBytes > estimate.freeBytes && <p role="alert">The estimate exceeds available disk space.</p>}
      <details><summary>Included and excluded paths</summary>
        <h4>Included</h4>{estimate.included.slice(0, limit).map(item => <p key={item.path}>{item.path} · {bytes(item.size)}</p>)}
        <h4>Excluded or unavailable</h4>{estimate.excluded.slice(0, limit).map(item => <p key={item.path}>{item.path} · {item.reason}</p>)}
        {limit < Math.max(estimate.included.length, estimate.excluded.length) && <button className="quiet-button" onClick={() => setLimit(n => n + 100)}>Show more paths</button>}
      </details>
    </>}
    <button className="quiet-button" onClick={() => setAttempt(n => n + 1)}>Refresh estimate</button>
  </section>
}
