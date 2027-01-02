import { contextBridge, ipcRenderer } from 'electron'
import type { FlashbackApi, RestoreChoice, RestoreProgress } from '../shared/contracts'

const api: FlashbackApi = Object.freeze({
  projectMemory: () => ipcRenderer.invoke('flashback:memory'),
  shareProjectMemory: (share: boolean) => ipcRenderer.invoke('flashback:memory-share', share),
  editProjectMemory: (input: Parameters<FlashbackApi['editProjectMemory']>[0]) => ipcRenderer.invoke('flashback:memory-edit', input),
  exportProjectMemory: () => ipcRenderer.invoke('flashback:memory-export'),
  buildInfo: () => ipcRenderer.invoke('flashback:build-info'),
  checkUpdates: () => ipcRenderer.invoke('flashback:check-updates'),
  setReleaseRepository: (repo: string) => ipcRenderer.invoke('flashback:release-repository', repo),
  openRelease: () => ipcRenderer.invoke('flashback:open-release'),
  testConnection: () => ipcRenderer.invoke('flashback:test-connection'),
  keepSearch: (turn: string) => ipcRenderer.invoke('flashback:keep-search', turn),
  keepCancel: () => ipcRenderer.invoke('flashback:keep-cancel'),
  keepConfirm: (token: string) => ipcRenderer.invoke('flashback:keep-confirm', token),
  protectionState: () => ipcRenderer.invoke('flashback:protection-state'),
  protectionStart: (input: Parameters<FlashbackApi['protectionStart']>[0]) => ipcRenderer.invoke('flashback:protection-start', input),
  protectionSave: () => ipcRenderer.invoke('flashback:protection-save'),
  protectionCancel: () => ipcRenderer.invoke('flashback:protection-cancel'),
  protectionRemove: (id: string) => ipcRenderer.invoke('flashback:protection-remove', id),
  previewSelective: (turn: string, resolutions: Parameters<FlashbackApi['previewSelective']>[1]) => ipcRenderer.invoke('flashback:preview-selective', turn, resolutions),
  confirmSelective: (token: string) => ipcRenderer.invoke('flashback:confirm-selective', token),
  renameBranch: (id: string, name: string) => ipcRenderer.invoke('flashback:rename-branch', id, name),
  historyDiff: (request: Parameters<FlashbackApi['historyDiff']>[0]) => ipcRenderer.invoke('flashback:history-diff', request),
  historicalTree: (checkpoint: string) => ipcRenderer.invoke('flashback:historical-tree', checkpoint),
  savedProjects: () => ipcRenderer.invoke('flashback:saved-projects'),
  openSavedProject: (id: string) => ipcRenderer.invoke('flashback:open-saved-project', id),
  timeline: () => ipcRenderer.invoke('flashback:timeline'),
  storageEstimate: () => ipcRenderer.invoke('flashback:storage-estimate'),
  getStoragePolicy: () => ipcRenderer.invoke('flashback:get-storage-policy'),
  setStoragePolicy: (policy: Parameters<FlashbackApi['setStoragePolicy']>[0]) => ipcRenderer.invoke('flashback:set-storage-policy', policy),
  agentState: () => ipcRenderer.invoke('flashback:agent-state'),
  agentControl: (operation: 'connect' | 'pause' | 'resume' | 'disconnect', source: 'codex' | 'claude' = 'codex') => ipcRenderer.invoke('flashback:agent-control', operation, source),
restoreState: () => ipcRenderer.invoke('flashback:restore-state'),
  previewRestore: (choice: RestoreChoice) => ipcRenderer.invoke('flashback:preview-restore', choice),
  previewUndo: () => ipcRenderer.invoke('flashback:preview-undo'),
  confirmRestore: (token: string) => ipcRenderer.invoke('flashback:confirm-restore', token),
  recoverRestore: () => ipcRenderer.invoke('flashback:recover-restore'),
  onRestoreProgress: (callback: (progress: RestoreProgress) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: Parameters<typeof callback>[0]) => callback(progress)
    ipcRenderer.on('flashback:restore-progress', listener)
    return () => { ipcRenderer.removeListener('flashback:restore-progress', listener) }
  },
  chooseProject: () => ipcRenderer.invoke('flashback:choose-project'),
  getStatus: () => ipcRenderer.invoke('flashback:get-status'),
  runDiagnostics: () => ipcRenderer.invoke('flashback:run-diagnostics'),
  createCheckpoint: () => ipcRenderer.invoke('flashback:create-checkpoint'),
  listCheckpoints: () => ipcRenderer.invoke('flashback:list-checkpoints'),
  pinCheckpoint: (id: string, pinned: boolean) => ipcRenderer.invoke('flashback:pin-checkpoint', id, pinned),
  storageUsage: () => ipcRenderer.invoke('flashback:storage-usage'),
  getRetention: () => ipcRenderer.invoke('flashback:get-retention'),
  setRetention: (keep: number) => ipcRenderer.invoke('flashback:set-retention', keep),
  cleanupPreview: () => ipcRenderer.invoke('flashback:cleanup-preview'),
  confirmCleanup: (token: string) => ipcRenderer.invoke('flashback:confirm-cleanup', token)
})
contextBridge.exposeInMainWorld('flashback', api)


