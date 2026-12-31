import { statfs } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { captureFiles } from './checkpoint-capture'
import type { StoragePolicy } from '../storage/storage-policy'

export type StorageEstimate = {
  included: Array<{ path: string; size: number }>
  excluded: Array<{ path: string; reason: string }>
  logicalBytes: number
  estimatedBytes: number
  freeBytes: number | null
  complete: boolean
}

/** Measure the vault volume without creating the vault or reading file contents. */
export async function freeSpaceAt(destination: string): Promise<number | null> {
  let path = resolve(destination)
  for (;;) {
    try {
      const stats = await statfs(path, { bigint: true })
      const bytes = stats.bavail * stats.bsize
      return Number(bytes > BigInt(Number.MAX_SAFE_INTEGER) ? BigInt(Number.MAX_SAFE_INTEGER) : bytes)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return null
      const parent = dirname(path)
      if (parent === path) return null
      path = parent
    }
  }
}

/** Conservative first-save estimate. Compression and deduplication can reduce it. */
export async function estimateStorage(project: string, destination: string, policy: StoragePolicy): Promise<StorageEstimate> {
  const included: StorageEstimate['included'] = []
  let logicalBytes = 0
  const scan = await captureFiles(project, async () => { throw new Error('Estimate must not save files') }, {
    policy, concurrency: 24, inspectOnly: (path, size) => { included.push({ path, size }); logicalBytes += size }
  })
  included.sort((a, b) => a.path.localeCompare(b.path))
  const excluded = scan.skipped.sort((a, b) => a.path.localeCompare(b.path))
  // Account for blob headers, encrypted index entries, and a temporary index.
  const metadata = Buffer.byteLength(JSON.stringify({ included, excluded }), 'utf8') * 2
  const estimatedBytes = logicalBytes + included.length * 32 + metadata + 4096
  return { included, excluded, logicalBytes, estimatedBytes, freeBytes: await freeSpaceAt(destination), complete: scan.complete }
}
