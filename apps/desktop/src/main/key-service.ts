import { readRestoreJournal } from '../../../../packages/core/src/restore/journal'
import { recoverRestore } from '../../../../packages/core/src/restore/transaction'
import { projectVault } from './vault-location'
import { app, safeStorage } from 'electron'
import { openOrCreateKey, type KeyProtector } from '../../../../packages/core/src/storage/key-store'
import { createCheckpoint } from '../../../../packages/core/src/capture/checkpoint-operation'
import { isAbsolute, relative, resolve } from 'node:path'
import { lstat, readdir, realpath } from 'node:fs/promises'
import { OperationQueue } from '../../../../packages/core/src/storage/operation-queue'
import { recoverTemporaryFiles } from '../../../../packages/core/src/storage/recovery'
import { CheckpointIndex } from '../../../../packages/core/src/storage/checkpoint-index'
import { validBranchName } from '../../../../packages/core/src/history/branches'
import { readAgentHistory, historyUsesCheckpoint } from '../../../../packages/core/src/agent/history'
import { readRetention, writeRetention } from '../../../../packages/core/src/storage/retention-settings'
import { cleanupConfirmed, cleanupPreview, recoverCleanup } from '../../../../packages/core/src/storage/cleanup'
import { join } from 'node:path'
import { defaultPolicy, readStoragePolicy, writeStoragePolicy, type StoragePolicy } from '../../../../packages/core/src/storage/storage-policy'

export const storageQueue = new OperationQueue()
type CaptureHooks = NonNullable<Parameters<typeof createCheckpoint>[3]>
let testCaptureHooks: CaptureHooks | undefined
type CleanupHooks = NonNullable<Parameters<typeof cleanupConfirmed>[3]>
let testCleanupHooks: CleanupHooks | undefined

/** Main-process test harness; packaged builds cannot enable it. */
export function setTestCaptureHooks(hooks: CaptureHooks | undefined): void {
  if (app.isPackaged || !process.env.FLASHBACK_TEST_ROOT) throw new Error('Test hooks unavailable')
  testCaptureHooks = hooks
}
export function setTestCleanupHooks(hooks: CleanupHooks | undefined): void {
  if (app.isPackaged || !process.env.FLASHBACK_TEST_ROOT) throw new Error('Test hooks unavailable')
  testCleanupHooks = hooks
}

/** Remove only recognized interrupted files, before permitting new writes. */
export async function recoverVault(vault: string): Promise<void> {
  await storageQueue.run(async () => {
    let info
    try { info = await lstat(vault) } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error }
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Invalid vault directory')
    for (const name of await readdir(vault)) {
      if (!/^[a-f0-9]{64}$/.test(name)) continue
      const path = join(vault, name)
      const project = await lstat(path)
      if (!project.isDirectory() || project.isSymbolicLink()) throw new Error('Invalid project vault')
      await recoverTemporaryFiles(path)
      const exists = async (file: string) => {
        try { await lstat(join(path, file)); return true }
        catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error }
      }
      if (!await exists('cleanup.enc') && !await exists('restore.enc')) continue
      const key = await openWindowsVaultKey(path)
      try {
        await recoverCleanup(path, key)
        const journal = await readRestoreJournal(path, key)
        if (journal?.pending) {
          const checked = await projectVault(journal.project, vault)
          if (checked.store.toLowerCase() !== path.toLowerCase()) throw new Error('Invalid restore project')
          const result = await recoverRestore(checked.project, path, key)
          // Unresolved conflicts remain journaled and are shown for the selected project.
          void result
        }
      } finally { key.fill(0) }
    }
  })
}

const protector: KeyProtector = {
  available: async () => process.platform === 'win32' && await safeStorage.isAsyncEncryptionAvailable(),
  encrypt: value => safeStorage.encryptStringAsync(value),
  decrypt: async value => (await safeStorage.decryptStringAsync(value)).result
}

/** Main-process only. Never expose the resulting key through IPC. */
export async function openWindowsVaultKey(root: string): Promise<Buffer> {
  return openOrCreateKey(root, protector)
}

export async function getStoragePolicy(store: string): Promise<StoragePolicy> {
  return storageQueue.run(async () => {
    try { await lstat(store) } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return defaultPolicy(); throw e }
    const key = await openWindowsVaultKey(store)
    try { return await readStoragePolicy(store, key) } finally { key.fill(0) }
  })
}
export async function setStoragePolicy(store: string, policy: StoragePolicy): Promise<void> {
  await storageQueue.run(async () => {
    const key = await openWindowsVaultKey(store)
    try { await writeStoragePolicy(store, key, policy) } finally { key.fill(0) }
  })
}

/** Internal desktop integration. Not exposed to the UI until reliability gates pass. */
export async function createWindowsCheckpoint(project: string, store: string) {
  return storageQueue.run(async () => {
  const root = await realpath(project)
  const target = resolve(store)
  const rel = relative(root, target)
  if (!rel || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..\\') && !rel.startsWith('../'))) throw new Error('Storage must be outside project')
  await recoverTemporaryFiles(target)
  const key = await openWindowsVaultKey(target)
  try { await recoverCleanup(target, key); return await createCheckpoint(root, target, key, testCaptureHooks, 'manual') }
  finally { key.fill(0) }
  })
}

export async function listWindowsCheckpoints(store: string) {
  return storageQueue.run(async () => {
    try { await lstat(store) } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error }
    const key = await openWindowsVaultKey(store)
    try {
      await recoverCleanup(store, key)
      const entries = await (await CheckpointIndex.open(join(store, 'index'), key)).list()
      return entries.map(entry => ({ id: entry.id, createdAt: entry.createdAt, status: entry.status ?? 'complete', size: entry.size ?? 0, pinned: entry.pinned, files: Object.keys(entry.files), skipped: entry.skipped ?? [] }))
    } finally { key.fill(0) }
  })
}

export async function pinWindowsCheckpoint(store: string, id: string, pinned: boolean): Promise<void> {
  await storageQueue.run(async () => {
    const key = await openWindowsVaultKey(store)
    try {
      await recoverCleanup(store, key)
      const journal = await readRestoreJournal(store, key)
      if (!pinned && (journal?.pending?.safety === id || journal?.history.some(entry => entry.safety === id) ||
        historyUsesCheckpoint(await readAgentHistory(store, key), id))) throw new Error('Checkpoint is required for recovery or agent history')
      await (await CheckpointIndex.open(join(store, 'index'), key)).setPinned(id, pinned)
    }
    finally { key.fill(0) }
  })
}

export async function renameWindowsBranch(store: string, id: string, name: string) {
  if (!validBranchName(name)) throw new Error('Invalid branch name')
  return storageQueue.run(async () => {
    const key = await openWindowsVaultKey(store)
    try {
      await recoverCleanup(store, key)
      await (await CheckpointIndex.open(join(store, 'index'), key)).renameBranch(id, name)
    } finally { key.fill(0) }
  })
}

export async function storageUsage(vault: string, projectStore: string): Promise<{ total: number; project: number }> {
  return storageQueue.run(async () => {
    async function size(path: string): Promise<number> {
      let info
      try { info = await lstat(path) } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0; throw error }
      if (info.isSymbolicLink()) throw new Error('Invalid storage link')
      if (info.isFile()) return info.size
      if (!info.isDirectory()) throw new Error('Invalid storage entry')
      let total = 0
      for (const entry of await readdir(path)) total += await size(join(path, entry))
      return total
    }
    return { total: await size(vault), project: await size(projectStore) }
  })
}

export async function getRetention(store: string): Promise<number> {
  return storageQueue.run(async () => {
    try { await lstat(store) } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 20; throw error }
    const key = await openWindowsVaultKey(store)
    try { return await readRetention(store, key) } finally { key.fill(0) }
  })
}

export async function setRetention(store: string, keep: number): Promise<void> {
  await storageQueue.run(async () => {
    const key = await openWindowsVaultKey(store)
    try { await recoverCleanup(store, key); await writeRetention(store, key, keep) } finally { key.fill(0) }
  })
}

export async function getCleanupPreview(store: string) {
  return storageQueue.run(async () => {
    try { await lstat(store) } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { keep: 20, token: '', remove: [] }; throw error }
    const key = await openWindowsVaultKey(store)
    try { await recoverCleanup(store, key); return await cleanupPreview(store, key) } finally { key.fill(0) }
  })
}

export async function runConfirmedCleanup(store: string, token: string) {
  return storageQueue.run(async () => {
    const key = await openWindowsVaultKey(store)
    try { await recoverCleanup(store, key); return await cleanupConfirmed(store, key, token, testCleanupHooks) } finally { key.fill(0) }
  })
}


import { type RestoreSelection, type RestorePreview } from '../../../../packages/core/src/restore/preview'
import { previewAgentRestore, confirmAgentRestore } from '../../../../packages/core/src/agent/rewind'
import { applyUndo, previewUndo, type UndoPreview } from '../../../../packages/core/src/restore/undo'
import { type Boundary } from '../../../../packages/core/src/restore/transaction'
import { previewSelective, type Resolution, type SelectivePlan } from '../../../../packages/core/src/selective/preview'
import { confirmSelective } from '../../../../packages/core/src/selective/execute'

export const windowsPreviewSelective = (project: string, store: string, turn: string, resolutions: Resolution[]) =>
  withRestoreKey(store, key => previewSelective(project, store, key, turn, resolutions))
export const windowsConfirmSelective = (project: string, store: string, plan: SelectivePlan, resolutions: Resolution[], boundary: Boundary) =>
  withRestoreKey(store, key => confirmSelective(project, store, key, plan, resolutions, true, boundary))

async function withRestoreKey<T>(store: string, job: (key: Buffer) => Promise<T>): Promise<T> {
  return storageQueue.run(async () => {
    const key = await openWindowsVaultKey(store)
    try { await recoverCleanup(store, key); return await job(key) } finally { key.fill(0) }
  })
}
export const withProtectionKey = withRestoreKey
export async function windowsRestoreState(store: string) {
  try { await lstat(store) } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { pending: false, undo: null, events: [] }; throw error }
  return withRestoreKey(store, async key => {
    const journal = await readRestoreJournal(store, key)
    const last = journal?.history.at(-1)
    return { pending: Boolean(journal?.pending), undo: !journal?.pending && last ? last.kind === 'undo' ? 'redo' as const : 'undo' as const : null, events: (journal?.history ?? []).map(entry => ({ id: entry.id, kind: entry.kind, createdAt: entry.createdAt ?? null })) }
  })
}
export const windowsPreviewRestore = (project: string, store: string, selection: RestoreSelection) =>
  withRestoreKey(store, key => previewAgentRestore(project, store, key, selection))
export const windowsConfirmRestore = (project: string, store: string, selection: RestoreSelection, preview: RestorePreview, boundary: Boundary) =>
  withRestoreKey(store, key => confirmAgentRestore(project, store, key, selection, preview, boundary))
export const windowsPreviewUndo = (project: string, store: string) => withRestoreKey(store, key => previewUndo(project, store, key))
export const windowsConfirmUndo = (project: string, store: string, preview: UndoPreview, boundary: Boundary) =>
  withRestoreKey(store, key => applyUndo(project, store, key, preview, true, boundary))
export const windowsRecoverRestore = (project: string, store: string) => withRestoreKey(store, key => recoverRestore(project, store, key))





/** A stable per-install transport credential, protected by the Windows account. */
export async function openInstallTransportToken(profile: string): Promise<string> {
  return storageQueue.run(async () => {
    const key = await openOrCreateKey(join(profile, 'transport'), protector)
    try { return key.toString('hex') } finally { key.fill(0) }
  })
}
