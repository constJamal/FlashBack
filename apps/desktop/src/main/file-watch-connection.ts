import { watchProject } from '../../../../packages/core/src/capture/watcher'
import { captureUnknownChanges } from '../../../../packages/core/src/agent/unknown-changes'
import { createWindowsCheckpoint, getStoragePolicy, openWindowsVaultKey, storageQueue } from './key-service'
import { exclusionReason } from '../../../../packages/core/src/storage/storage-policy'

/** File-only capture never assigns changes to an agent or a prompt. */
export class FileWatchConnection {
  private monitor?: ReturnType<typeof watchProject>
  get active() { return !!this.monitor }
  async start(project: string, store: string) {
    await this.stop()
    const policy = await getStoragePolicy(store)
    await createWindowsCheckpoint(project, store)
    this.monitor = watchProject(project, (paths, force) => storageQueue.run(async () => {
      const key = await openWindowsVaultKey(store)
      try { return await captureUnknownChanges(project, store, key, paths, force) }
      finally { key.fill(0) }
    }), { isExcluded: path => Boolean(exclusionReason(path, policy)) })
  }
  async stop() {
    const monitor = this.monitor
    if (!monitor) return
    try { await monitor.flush(true, true) }
    finally { await monitor.close(); this.monitor = undefined }
  }
}
