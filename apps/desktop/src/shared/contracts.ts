export type Project = { path: string; name: string }
export type CheckpointSummary = { id: string; createdAt: string; status: 'complete' | 'complete-with-warnings'; size: number; pinned: boolean; files: string[]; skipped: Array<{ path: string; reason: string }> }
export type CleanupPreview = { keep: number; token: string; remove: Array<{ id: string; createdAt: string; files: number; size: number }> }
export type DiagnosticsReport = {
  state: 'passed'; files: number; bytes: number; firstScanMs: number; repeatScanMs: number;
  changedFiles: number; events: number; durable: false
}
export type AgentView = {
  state: 'active' | 'waiting' | 'paused' | 'disconnected' | 'incomplete'
  source?: 'codex' | 'claude'; claudeAvailable?: boolean
  watching?: boolean; protection?: 'verified' | 'waiting' | 'incomplete'; version?: string | null
  sessions: Array<{ id: string; startedAt: string; endedAt?: string; turns: Array<{
    id: string; startedAt: string; prompt?: string; status: string; before: string | null; after: string | null; reasons: string[]; changedFiles: number | null
    actions: Array<{ id: string; tool?: string; before: string | null; after: string | null }>
  }> }>
  unknown: Array<{ checkpoint: string; at: string; files: number }>
}
export interface FlashbackApi {
  projectMemory(): Promise<import('../../../../packages/core/src/memory/project-memory').MemoryView>
  shareProjectMemory(share: boolean): Promise<import('../../../../packages/core/src/memory/project-memory').MemoryView>
  editProjectMemory(input: { checkpoint: string | null; notes: import('../../../../packages/core/src/memory/project-memory').MemoryNotes }): Promise<import('../../../../packages/core/src/memory/project-memory').MemoryView>
  exportProjectMemory(): Promise<boolean>
  buildInfo(): Promise<{ version: string; commit: string }>
  checkUpdates(): Promise<{ state: 'unconfigured' | 'current' | 'available' | 'offline'; repo: string | null; version: string; latest: string | null }>
  setReleaseRepository(repo: string): Promise<void>
  openRelease(): Promise<void>
  testConnection(): Promise<{ state: 'verified' | 'waiting' | 'incomplete'; version: string | null }>
  keepSearch(turn: string): Promise<KeepView | null>
  keepCancel(): Promise<void>
  keepConfirm(token: string): Promise<RestoreOutcome | null>
  protectionState(): Promise<ProtectionView>
  protectionStart(input: { name: string; start: string; url: string }): Promise<ProtectionView>
  protectionSave(): Promise<ProtectionView>
  protectionCancel(): Promise<ProtectionView>
  protectionRemove(id: string): Promise<ProtectionView>
  previewSelective(turn: string, resolutions: import('../../../../packages/core/src/selective/preview').Resolution[]): Promise<SelectiveView>
  confirmSelective(token: string): Promise<RestoreOutcome>
  renameBranch(id: string, name: string): Promise<void>
  historyDiff(request: import('../../../../packages/core/src/history/diff').DiffRequest): Promise<import('../../../../packages/core/src/history/diff').FileDiff>
  historicalTree(checkpoint: string): Promise<import('../../../../packages/core/src/history/tree').HistoricalTree>
  savedProjects(): Promise<import('../../../../packages/core/src/history/projects').SavedProject[]>
  openSavedProject(id: string): Promise<Project>
  timeline(): Promise<ReturnType<typeof import('../../../../packages/core/src/history/timeline').buildTimeline>>
  storageEstimate(): Promise<import('../../../../packages/core/src/capture/estimate').StorageEstimate>
  getStoragePolicy(): Promise<StoragePolicy>
  setStoragePolicy(policy: StoragePolicy): Promise<StoragePolicy>
  agentState(): Promise<AgentView>
  agentControl(operation: 'connect' | 'pause' | 'resume' | 'disconnect', source?: 'codex' | 'claude'): Promise<AgentView>
restoreState(): Promise<RestoreState>
  previewRestore(choice: RestoreChoice): Promise<RestoreView>
  previewUndo(): Promise<RestoreView>
  confirmRestore(token: string): Promise<RestoreOutcome>
  recoverRestore(): Promise<RestoreOutcome>
  onRestoreProgress(callback: (progress: RestoreProgress) => void): () => void
  chooseProject(): Promise<Project | null>
  getStatus(): Promise<{ state: 'not-configured' }>
  runDiagnostics(): Promise<DiagnosticsReport>
  createCheckpoint(): Promise<{ status: 'complete' | 'complete-with-warnings'; skipped: Array<{ path: string; reason: string }> }>
  listCheckpoints(): Promise<CheckpointSummary[]>
  pinCheckpoint(id: string, pinned: boolean): Promise<void>
  storageUsage(): Promise<{ total: number; project: number }>
  getRetention(): Promise<number>
  setRetention(keep: number): Promise<void>
  cleanupPreview(): Promise<CleanupPreview>
  confirmCleanup(token: string): Promise<{ cancelled: boolean; checkpoints?: number; blobs?: number }>
}
export type KeepView = { token: string; wholeTurn: boolean; checks: number; files: Array<{
  path: string; before: { text: string; format: 'text' | 'base64'; hash: string } | null;
  after: { text: string; format: 'text' | 'base64'; hash: string } | null;
  diff: import('../../../../packages/core/src/history/diff').DiffRow[] | null }> }
export type ProtectionView = { recording: boolean; selected: boolean; busy: boolean; message: string;
  checks: Array<{ id: string; name: string; last?: { turn: string; state: 'passed' | 'failed' | 'flaky' | 'inconclusive' | 'build-failed';
    attribution: 'turn' | 'uncertain' | 'unattributed' } }> }
export type SelectiveView = { token: string; warning: string; rows: Array<{
  path: string; state: 'merged' | 'unchanged' | 'conflict' | 'kept'; reason?: string; editable: boolean
  currentText?: string | null; proposedText?: string | null
}> }
export type { StorageEstimate } from '../../../../packages/core/src/capture/estimate'
export type RestoreChoice = { kind: 'checkpoint'; checkpoint: string } | { kind: 'file'; checkpoint: string; path: string } |
  { kind: 'turn' | 'session'; id: string } | { kind: 'time'; at: string }
export type RestoreView = { token: string; kind: 'restore' | 'undo' | 'redo'; operations: Array<{ path: string; action: 'create' | 'overwrite' | 'delete' | 'unchanged' }>; warnings: Array<{ path: string; reason: string }> }
export type RestoreOutcome = { state: 'completed' | 'blocked' | 'recovery-required' | 'cancelled'; completed: string[]; conflicts: string[] }
export type RestoreState = { pending: boolean; undo: 'undo' | 'redo' | null; events: Array<{ id: string; kind: 'restore' | 'undo' | 'redo'; createdAt: string | null }> }
export type RestoreProgress = { completed: number; total: number }


import type { StoragePolicy } from '../../../../packages/core/src/storage/storage-policy'
export type { StoragePolicy } from '../../../../packages/core/src/storage/storage-policy'
