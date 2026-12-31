import { Worker } from 'node:worker_threads'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { openWindowsVaultKey, storageQueue } from './key-service'
import { rememberProject, savedProjects } from '../../../../packages/core/src/history/projects'
import type { buildTimeline } from '../../../../packages/core/src/history/timeline'
import type { HistoricalTree } from '../../../../packages/core/src/history/tree'
import type { DiffRequest, FileDiff } from '../../../../packages/core/src/history/diff'
type Query = { kind: 'tree'; checkpoint: string } | { kind: 'diff'; input: DiffRequest }

export async function listSavedProjects(profile: string) {
  return storageQueue.run(async () => {
    const root = join(profile, 'project-registry')
    try { await lstat(root) } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []; throw e }
    const key = await openWindowsVaultKey(root)
    try { return await savedProjects(root, key) } finally { key.fill(0) }
  })
}
export async function registerProject(profile: string, path: string, name: string) {
  return storageQueue.run(async () => {
    const root = join(profile, 'project-registry'), key = await openWindowsVaultKey(root)
    try { return await rememberProject(root, key, path, name) } finally { key.fill(0) }
  })
}
/** The renderer receives only the result. The key stays in the backend worker. */
export async function historyQuery<T>(workerPath: string, store: string, projectId: string, request?: Query, project?: string): Promise<T> {
  return storageQueue.run(async () => {
    try { await lstat(store) } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT' && !request) return { entries: [], events: [], branches: [], cursor: null } as T
      throw e
    }
    const key = await openWindowsVaultKey(store)
    try {
      return await new Promise<T>((resolve, reject) => {
        const worker = new Worker(workerPath, { workerData: { store, projectId, key, request, project } })
        let done = false
        const finish = (value?: T) => {
          if (done) return
          done = true; clearTimeout(timer)
          void worker.terminate().then(() => value ? resolve(value) : reject(new Error('History unavailable')), reject)
        }
        const timer = setTimeout(() => finish(), 180000)
        worker.once('message', message => finish(message?.ok ? message.value : undefined))
        worker.once('error', () => finish())
        worker.once('exit', () => finish())
      })
    } finally { key.fill(0) }
  })
}
export const loadTimeline = (worker: string, store: string, projectId: string) => historyQuery<ReturnType<typeof buildTimeline>>(worker, store, projectId)
export const loadTree = (worker: string, store: string, projectId: string, checkpoint: string) =>
  historyQuery<HistoricalTree>(worker, store, projectId, { kind: 'tree', checkpoint })
export const loadDiff = (worker: string, store: string, projectId: string, project: string, input: DiffRequest) =>
  historyQuery<FileDiff>(worker, store, projectId, { kind: 'diff', input }, project)
