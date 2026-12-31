import { lstat } from 'node:fs/promises'
import { checkedPath } from './paths'
import { legacyPolicy, protectedPath, type StoragePolicy } from '../storage/storage-policy'
import type { Checkpoint } from '../storage/checkpoint-index'

/** Preserve exclusions recorded since the target, even if settings later change. */
export function policiesSince(entries: Checkpoint[], id: string): StoragePolicy[] {
  const start = entries.findIndex(entry => entry.id === id)
  if (start < 0) throw new Error('Checkpoint unavailable')
  return [...new Map(entries.slice(start).map(entry => {
    const policy = entry.policy ?? legacyPolicy()
    return [JSON.stringify(policy), policy] as const
  })).values()]
}

/** Check both the current file and any content that would be written. */
export async function assertPathAllowed(project: string, path: string, policies: StoragePolicy[], targetSize?: number): Promise<void> {
  if (protectedPath(path, policies, targetSize)) throw new Error('Excluded file is protected')
  const full = await checkedPath(project, path)
  try {
    const info = await lstat(full)
    if (protectedPath(path, policies, info.size)) throw new Error('Excluded file is protected')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}
