import { createHmac } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { captureFiles } from './checkpoint-capture'
import { CheckpointIndex } from '../storage/checkpoint-index'
import { EncryptedVault } from '../storage/encrypted-vault'
import { legacyPolicy, readStoragePolicy } from '../storage/storage-policy'
import { readRestoreJournal } from '../restore/journal'
import { pendingBranchEvent } from '../history/branches'

/** Full reconciliation hashes every included file but writes only new content. */
export async function reconcileCapture(project: string, store: string, key: Buffer, groupId?: string, skipUnchanged = false) {
  const root = await realpath(project), destination = await realpath(store)
  const rel = relative(root, destination)
  if (!rel || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep))) throw new Error('Storage must be outside project')
  const index = await CheckpointIndex.open(join(destination, 'index'), key)
  const records = await index.list()
  const previous = records.at(-1)
  const needsBranch = pendingBranchEvent(records, await readRestoreJournal(destination, key))
  const policy = await readStoragePolicy(destination, key)
  const vault = await EncryptedVault.open(join(destination, 'blobs'), key)
  let size = 0, written = 0
  const verified = new Map<string, Promise<void>>()
  const captured = await captureFiles(root, async (name, bytes) => {
    const id = createHmac('sha256', key).update('flashback-blob-v1\0').update(bytes).digest('hex')
    if (!previous || !Object.hasOwn(previous.files, name) || previous.files[name] !== id) {
      const saved = await vault.put(bytes)
      if (saved !== id || !(await vault.get(id)).equals(bytes)) throw new Error('Content verification failed')
      written++
    } else {
      let check = verified.get(id)
      if (!check) {
        check = vault.get(id).then(content => { if (!content.equals(bytes)) throw new Error('Content verification failed') })
        verified.set(id, check)
      }
      await check
    }
    size += bytes.length
    return id
  }, { concurrency: 24, policy })
  const changed = [...new Set([...Object.keys(previous?.files ?? {}), ...Object.keys(captured.files)])]
    .filter(name => previous?.files[name] !== captured.files[name])
  if (skipUnchanged && !needsBranch && previous && JSON.stringify(previous.policy ?? legacyPolicy()) === JSON.stringify(policy) && !changed.length && JSON.stringify(previous.skipped ?? []) === JSON.stringify(captured.skipped))
    return { checkpoint: previous.id, verified: captured.complete, skipped: captured.skipped, written, changed, created: false, hadPrevious: true }
  const checkpoint = await index.commit(captured.files, { status: captured.skipped.length ? 'complete-with-warnings' : 'complete',
    skipped: captured.skipped, size, policy, ...(groupId ? { groupId } : {}) })
  return { checkpoint: checkpoint.id, verified: captured.complete, skipped: captured.skipped, written, changed, created: true, hadPrevious: Boolean(previous) }
}
