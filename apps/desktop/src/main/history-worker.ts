import { parentPort, workerData } from 'node:worker_threads'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { CheckpointIndex } from '../../../../packages/core/src/storage/checkpoint-index'
import { readAgentHistory } from '../../../../packages/core/src/agent/history'
import { readRestoreJournal } from '../../../../packages/core/src/restore/journal'
import { buildTimeline } from '../../../../packages/core/src/history/timeline'
import { historicalTree } from '../../../../packages/core/src/history/tree'
import { compareHistory, validDiffRequest, type DiffRequest } from '../../../../packages/core/src/history/diff'

async function run() {
  const { store, projectId, project, request } = workerData as { store: string; projectId: string; project?: string; request?: { kind: 'tree'; checkpoint: string } | { kind: 'diff'; input: DiffRequest } }
  const key = Buffer.from(workerData.key)
  try {
    if (request?.kind === 'tree') return await historicalTree(store, key, request.checkpoint)
    if (request?.kind === 'diff' && project && validDiffRequest(request.input)) return await compareHistory(project, store, key, request.input)
    if (request) throw new Error('Invalid history request')
    try { await lstat(join(store, 'index', 'index.enc')) }
    catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { entries: [], events: [], branches: [], cursor: null }; throw e }
    const records = await (await CheckpointIndex.open(join(store, 'index'), key, true)).list()
    return buildTimeline(projectId, records, await readAgentHistory(store, key), await readRestoreJournal(store, key))
  } finally { key.fill(0) }
}
void run().then(value => parentPort?.postMessage({ ok: true, value })).catch(() => parentPort?.postMessage({ ok: false }))
