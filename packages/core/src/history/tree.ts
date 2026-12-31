import { extname, join } from 'node:path'
import { CheckpointIndex, type Checkpoint } from '../storage/checkpoint-index'
import { EncryptedVault } from '../storage/encrypted-vault'
import { validRestorePath } from '../restore/paths'
import { compareFiles, type FileChange } from './timeline'

export type TreeFile = { path: string; kind: FileChange['kind'] | 'unknown'; size: number | null; type: string; reason?: string }
export type HistoricalTree = { files: TreeFile[]; warnings: Array<{ path: string; reason: string }>; parentKnown: boolean }
export const validCheckpointId = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id)
export async function readHistoryRecords(store: string, key: Buffer): Promise<Checkpoint[]> {
  return (await CheckpointIndex.open(join(store, 'index'), key, true)).list()
}
export async function historicalTree(store: string, key: Buffer, id: string): Promise<HistoricalTree> {
  if (!validCheckpointId(id)) throw new Error('Invalid checkpoint')
  const records = await readHistoryRecords(store, key), current = records.find(r => r.id === id)
  if (!current) throw new Error('Checkpoint unavailable')
  const parent = records.find(r => r.id === current.parent)
  const changes = compareFiles(current, parent)
  const vault = await EncryptedVault.open(join(store, 'blobs'), key, true)
  const sizes = new Map<string, Promise<number | null>>()
  const size = (blob: string) => {
    let result = sizes.get(blob)
    if (!result) { result = vault.get(blob).then(bytes => bytes.length).catch(() => null); sizes.set(blob, result) }
    return result
  }
  const files: TreeFile[] = []
  // Bound open handles and decompression work.
  for (let i = 0; i < changes.length; i += 24) {
    const batch = await Promise.all(changes.slice(i, i + 24).filter(c => validRestorePath(c.path)).map(async c => {
      const blob = current.files[c.path] ?? parent?.files[c.path]
      const unknown = Boolean((current.unknownAfterRestore || current.parent && !parent) && c.kind !== 'excluded')
      const length = blob ? await size(blob) : null
      return { path: c.path, kind: unknown ? 'unknown' as const : c.kind, size: length,
        type: extname(c.path).slice(1).toLowerCase() || 'file',
        ...(c.reason ? { reason: c.reason } : blob && length === null ? { reason: 'Saved content unavailable' } : {}) }
    }))
    files.push(...batch)
  }
  return { files, warnings: current.skipped ?? [], parentKnown: !current.unknownAfterRestore && (!current.parent || Boolean(parent)) }
}
