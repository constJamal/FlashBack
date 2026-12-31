import { useEffect, useState } from 'react'
import type { StoragePolicy } from '../../shared/contracts'

export function StoragePolicySettings({ onSaved }: { onSaved: () => void }) {
  const [policy, setPolicy] = useState<StoragePolicy | null>(null)
  const [rules, setRules] = useState('')
  const [limit, setLimit] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let active = true
    void window.flashback.getStoragePolicy().then(value => {
      if (!active) return
      setPolicy(value); setRules(value.exclusions.join('\n')); setLimit(String(value.maxFileBytes / 1048576))
    }).catch(() => { if (active) setMessage('Could not read project exclusions.') })
    return () => { active = false }
  }, [])
  async function save() {
    if (!policy || !/^\d+$/.test(limit) || Number(limit) < 1 || Number(limit) > 16) {
      setMessage('Enter a file limit from 1 to 16 MiB.'); return
    }
    setBusy(true); setMessage('')
    try {
      const value = await window.flashback.setStoragePolicy({ version: 1, exclusions: rules.split(/\r?\n/).map(s => s.trim()).filter(Boolean), maxFileBytes: Number(limit) * 1048576 })
      setPolicy(value); setRules(value.exclusions.join('\n')); setMessage('Project exclusions saved.'); onSaved()
    } catch { setMessage('Could not save exclusions. Use valid project-relative paths, one per line.') }
    finally { setBusy(false) }
  }
  return <section className="storage-settings" aria-label="Project exclusions">
    <h3>Project exclusions</h3>
    <p>Excluded files cannot be restored. Git metadata, links and databases are always excluded.</p>
    {policy && <>
      <label>Excluded names or paths, one per line
        <textarea aria-label="Excluded names or paths" value={rules} onChange={e => setRules(e.target.value)} />
      </label>
      <p>Names match at any depth. Paths containing / are relative to the project.</p>
      <label>Maximum file size (MiB) <input type="number" min="1" max="16" aria-label="Maximum file size" value={limit} onChange={e => setLimit(e.target.value)} /></label>
      <button className="quiet-button" disabled={busy} onClick={save}>Save exclusions</button>
    </>}
    {message && <p role="status">{message}</p>}
  </section>
}
