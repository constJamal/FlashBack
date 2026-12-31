import { realpath } from 'node:fs/promises'
import { prepareRestore } from './prepare'
import { transact, type Boundary } from './transaction'
import type { RestorePreview, RestoreSelection } from './preview'

export async function confirmRestore(project: string, store: string, key: Buffer, selection: RestoreSelection,
  preview: RestorePreview, confirmed: boolean, boundary?: Boundary) {
  if (confirmed !== true) throw new Error('Confirmation required')
  if (!preview.operations.some(op => op.action !== 'unchanged')) throw new Error('No changes to restore')
  const prepared = await prepareRestore(await realpath(project), store, key, selection, preview)
  return transact(project, store, key, prepared.safety, prepared.changes, prepared.originals, 'restore', boundary,
    selection.kind === 'file' ? undefined : preview.checkpoint)
}

