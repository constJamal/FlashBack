import { join } from 'node:path'
import { EncryptedVault } from '../storage/encrypted-vault'
import { hashBytes, type RestoreOperation } from '../restore/preview'
import { protectOperations } from '../restore/prepare'
import { transact, type Boundary } from '../restore/transaction'
import { previewSelective, type Resolution, type SelectivePlan } from './preview'

/** Run under the same storage queue as restore and cleanup. */
export async function confirmSelective(project: string, store: string, key: Buffer, plan: SelectivePlan,
  resolutions: Resolution[], confirmed: boolean, boundary?: Boundary) {
  if (confirmed !== true) throw new Error('Confirmation required')
  const fresh = await previewSelective(project, store, key, plan.turn, resolutions)
  if (fresh.fingerprint !== plan.fingerprint) throw new Error('Files changed. Create a new preview.')
  if (fresh.rows.some(row => row.state === 'conflict')) throw new Error('Resolve every conflict before applying')
  const vault = await EncryptedVault.open(join(store, 'blobs'), key)
  const changes: RestoreOperation[] = []
  for (const row of fresh.rows) {
    if (row.state !== 'merged') continue
    const target = row.target === null ? null : await vault.put(row.target)
    changes.push({ path: row.path, expected: row.expected, target,
      action: target === null ? 'delete' : row.expected === null ? 'create' : 'overwrite' })
  }
  if (!changes.length) throw new Error('No changes to apply')
  // Check that the materialized content matches the preview before journaling.
  for (const op of changes) {
    const row = fresh.rows.find(r => r.path === op.path)!
    if (op.target && hashBytes(await vault.get(op.target)) !== hashBytes(row.target!)) throw new Error('Invalid merged content')
  }
  const protectedChanges = await protectOperations(project, store, key, changes)
  return transact(project, store, key, protectedChanges.safety, protectedChanges.changes,
    protectedChanges.originals, 'restore', boundary)
}
