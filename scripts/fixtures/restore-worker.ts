import { CheckpointIndex } from '../../packages/core/src/storage/checkpoint-index'
import { previewRestore } from '../../packages/core/src/restore/preview'
import { prepareRestore } from '../../packages/core/src/restore/prepare'
import { transact, recoverRestore } from '../../packages/core/src/restore/transaction'
import { join } from 'node:path'

const root = process.env.FLASHBACK_RESTORE_FIXTURE!
const project = join(root, 'project'), store = join(root, 'store')
const key = Buffer.from(process.env.FLASHBACK_FIXTURE_KEY!, 'hex')
const stop = process.env.FLASHBACK_FIXTURE_BOUNDARY!
const boundary = async (point: string) => {
  if (point === stop) {
    process.send?.({ point })
    await new Promise<void>(() => { setInterval(() => {}, 1000) })
  }
}
if (process.env.FLASHBACK_FIXTURE_MODE === 'recover') await recoverRestore(project, store, key, boundary)
else {
  const entries = await (await CheckpointIndex.open(join(store, 'index'), key)).list()
  const selection = { kind: 'checkpoint' as const, checkpoint: entries[0].id }
  const preview = await previewRestore(project, store, key, selection)
  const prepared = await prepareRestore(project, store, key, selection, preview)
  await transact(project, store, key, prepared.safety, prepared.changes, prepared.originals, 'restore', boundary)
}
