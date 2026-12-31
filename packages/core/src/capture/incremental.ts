import { lstat, open, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { CheckpointIndex } from '../storage/checkpoint-index'
import { EncryptedVault } from '../storage/encrypted-vault'
import { checkedPath, validRestorePath } from '../restore/paths'
import { exclusionReason, legacyPolicy, readStoragePolicy } from '../storage/storage-policy'
import { reconcileCapture } from './reconcile'
import { readRestoreJournal } from '../restore/journal'
import { pendingBranchEvent } from '../history/branches'

export type DeltaCapture = { checkpoint: string; changed: string[]; skipped: Array<{ path: string; reason: string }>; reads: number; reconcileRequired: boolean; reconciled?: boolean; created: boolean }

/** Capture only known candidates. The caller must reconcile when watcher coverage is uncertain. */
export async function captureIncremental(project: string, store: string, key: Buffer, candidates: string[], groupId?: string, skipUnchanged = false): Promise<DeltaCapture> {
  const root = await realpath(project), destination = await realpath(store)
  const rel = relative(root, destination)
  if (!rel || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..\\') && !rel.startsWith('../'))) throw new Error('Storage must be outside project')
  if (candidates.length > 4096 || candidates.some(p => !validRestorePath(p))) throw new Error('Invalid capture candidates')
  const index = await CheckpointIndex.open(join(destination, 'index'), key)
  const records = await index.list()
  const previous = records.at(-1)
  if (!previous) throw new Error('A verified baseline is required')
  const policy = await readStoragePolicy(destination, key)
  if (pendingBranchEvent(records, await readRestoreJournal(destination, key))) {
    const result = await reconcileCapture(project, store, key, groupId)
    return { ...result, reads: 0, reconcileRequired: !result.verified, reconciled: true }
  }
  // A changed policy or an excluded action needs a full reconciliation.
  const excludedCandidate = candidates.some(name => exclusionReason(name, policy))
  if (JSON.stringify(previous.policy ?? legacyPolicy()) !== JSON.stringify(policy) || excludedCandidate) {
    const result = await reconcileCapture(project, store, key, groupId, skipUnchanged)
    return { ...result, reads: 0, reconcileRequired: excludedCandidate || !result.verified, reconciled: true }
  }
  const vault = await EncryptedVault.open(join(destination, 'blobs'), key)
  const files: Record<string, string> = Object.assign(Object.create(null), previous.files)
  const skipped = new Map((previous.skipped ?? []).map(item => [item.path, item.reason]))
  const changed: string[] = []
  let size = previous.size ?? 0, reads = 0, reconcileRequired = false
  if (previous.size === undefined) for (const id of Object.values(files)) size += (await vault.get(id)).length
  for (const name of new Set(candidates)) {
    let storage = false
    try {
      const path = await checkedPath(root, name, true)
      let info
      try { info = await lstat(path) } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        if (Object.keys(files).some(p => p.startsWith(name + '/'))) { reconcileRequired = true; continue }
        if (Object.hasOwn(files, name)) {
          storage = true
          size -= (await vault.get(files[name])).length
          delete files[name]; changed.push(name)
        }
        skipped.delete(name); continue
      }
      // Watchers also report directories. Reconcile their contents rather than
      // treating the directory itself as an unreadable file.
      if (info.isDirectory() && !info.isSymbolicLink()) { reconcileRequired = true; continue }
      if (exclusionReason(name, policy, info.size)) {
        const result = await reconcileCapture(project, store, key, groupId, skipUnchanged)
        return { ...result, reads, reconcileRequired: true, reconciled: true }
      }
      if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > 16 * 1024 * 1024) throw new Error('Unsupported file')
      let bytes: Buffer | undefined
      for (let attempt = 0; attempt < 3 && !bytes; attempt++) {
        try {
          await checkedPath(root, name)
          const handle = await open(path, 'r')
          try {
            const before = await handle.stat()
            if (before.size > policy.maxFileBytes || before.dev !== info.dev || before.ino !== info.ino) continue
            const buffer = Buffer.alloc(before.size + 1)
            let offset = 0
            while (offset < buffer.length) { const result = await handle.read(buffer, offset, buffer.length - offset, offset); if (!result.bytesRead) break; offset += result.bytesRead }
            const after = await handle.stat(), current = await lstat(path)
            await checkedPath(root, name)
            if (offset === before.size && before.dev === after.dev && before.ino === after.ino && after.dev === current.dev &&
              after.ino === current.ino && before.size === after.size && after.size === current.size &&
              before.mtimeMs === after.mtimeMs && after.mtimeMs === current.mtimeMs && before.ctimeMs === after.ctimeMs && current.nlink === 1) bytes = buffer.subarray(0, offset)
          } finally { await handle.close() }
        } catch { /* Retry ordinary concurrent changes. */ }
      }
      if (!bytes) throw new Error('Unstable or unreadable')
      reads++
      const old = Object.hasOwn(files, name) ? files[name] : undefined
      storage = true
      const oldBytes = old ? await vault.get(old) : undefined
      if (!oldBytes?.equals(bytes)) {
        const id = await vault.put(bytes)
        if (!(await vault.get(id)).equals(bytes)) throw new Error('Verification failed')
        files[name] = id; size += bytes.length - (oldBytes?.length ?? 0); changed.push(name)
      }
      skipped.delete(name)
    } catch (error) {
      if (storage) throw error
      // A failed read must never be represented as a verified old version.
      if (Object.hasOwn(files, name)) { size -= (await vault.get(files[name])).length; delete files[name] }
      skipped.set(name, 'unsupported, unstable or unreadable'); reconcileRequired = true
    }
  }
  const warnings = [...skipped].map(([path, reason]) => ({ path, reason }))
  if (skipUnchanged && !changed.length && JSON.stringify(warnings) === JSON.stringify(previous.skipped ?? []))
    return { checkpoint: previous.id, changed, skipped: warnings, reads, reconcileRequired, created: false }
  const checkpoint = await index.commit(files, { status: warnings.length ? 'complete-with-warnings' : 'complete', skipped: warnings, size, policy, ...(groupId ? { groupId } : {}) })
  return { checkpoint: checkpoint.id, changed, skipped: warnings, reads, reconcileRequired, created: true }
}

