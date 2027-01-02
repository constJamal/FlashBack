import { syncProjectMemory, type MemoryNotes } from '../../../../packages/core/src/memory/project-memory'
import { openWindowsVaultKey, storageQueue } from './key-service'

export function windowsMemory(store: string, commit?: string | null, edit?: { checkpoint: string | null; notes: MemoryNotes }, share?: boolean, heads?: string[]) {
  return storageQueue.run(async () => {
    const key = await openWindowsVaultKey(store)
    try { return await syncProjectMemory(store, key, commit, edit, share, heads) } finally { key.fill(0) }
  })
}
