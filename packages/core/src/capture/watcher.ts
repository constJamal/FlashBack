import { watch, type FSWatcher } from 'node:fs'
import { validRestorePath } from '../restore/paths'
import { defaultPolicy, exclusionReason } from '../storage/storage-policy'

/** Notifications are hints. Overflow, missing names and the timer require a full scan. */
export function watchProject(root: string, onBatch: (paths: string[] | null, force: boolean) => Promise<boolean>,
  options: { debounceMs?: number; reconcileMs?: number; isExcluded?: (path: string) => boolean } = {}) {
  let watcher: FSWatcher | undefined, timer: NodeJS.Timeout | undefined, closed = false, full = false
  const paths = new Set<string>()
  let chain: Promise<void> = Promise.resolve()
  const schedule = () => {
    if (closed || timer) return
    timer = setTimeout(() => { timer = undefined; void flush(false).catch(() => {}) }, options.debounceMs ?? 750)
    timer.unref()
  }
  function notify(name: string | null) {
    if (closed) return
    const path = name?.replaceAll('\\', '/')
    if (path && (options.isExcluded?.(path) ?? Boolean(exclusionReason(path, defaultPolicy())))) return
    if (!path || !validRestorePath(path) || paths.size >= 2048) { full = true; paths.clear() }
    else if (!full) paths.add(path)
    if (full || paths.size) schedule()
  }
  function flush(force = false, reconcile = false): Promise<void> {
    if (timer) { clearTimeout(timer); timer = undefined }
    if (reconcile) full = true
    const work = chain.then(async () => {
      if (closed || (!full && !paths.size && !force)) return
      const batch = full ? null : [...paths]
      full = false; paths.clear()
      try {
        if (!await onBatch(batch, force)) {
          if (batch === null) full = true
          else for (const path of batch) paths.add(path)
          schedule()
        }
      } catch { full = true; schedule(); throw new Error('Project reconciliation failed') }
    })
    chain = work.catch(() => {})
    return work
  }
  try {
    watcher = watch(root, { recursive: true, persistent: false }, (_event, name) => notify(name?.toString() ?? null))
    watcher.on('error', () => { full = true; schedule() })
  } catch { full = true; schedule() }
  const interval = setInterval(() => { void flush(false, true).catch(() => {}) }, options.reconcileMs ?? 120000)
  interval.unref()
  return {
    flush, notify,
    async close() { closed = true; if (timer) clearTimeout(timer); clearInterval(interval); watcher?.close(); await chain }
  }
}
