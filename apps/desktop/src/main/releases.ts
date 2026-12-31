import { safeStorage } from 'electron'
import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicPrivateFile } from './connection-record'
import { parseVersion, releaseInfo, validRepository } from '../../../../packages/core/src/release/updates'

export async function readReleaseRepository(profile: string): Promise<string | null> {
  const path = join(profile, 'release-settings.enc')
  try {
    const info = await lstat(path)
    if (!info.isFile() || info.isSymbolicLink() || info.size > 16384) throw new Error('Invalid settings')
    const { result } = await safeStorage.decryptStringAsync(await readFile(path))
    if (!validRepository(result)) throw new Error('Invalid settings')
    return result
  } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error }
}
export async function saveReleaseRepository(profile: string, repo: string) {
  if (!validRepository(repo) || !await safeStorage.isAsyncEncryptionAvailable()) throw new Error('Invalid settings')
  await atomicPrivateFile(join(profile, 'release-settings.enc'), await safeStorage.encryptStringAsync(repo))
}
export async function checkRelease(repo: string, version: string, request: typeof fetch = fetch) {
  if (!validRepository(repo)) throw new Error('Invalid repository')
  const response = await request('https://api.github.com/repos/' + repo + '/releases/latest', {
    headers: { Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(8000), redirect: 'error'
  })
  if (!response.ok) throw new Error('Release check unavailable')
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Release response unavailable')
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > 1024 * 1024) throw new Error('Release response too large')
      chunks.push(value)
    }
  } finally { await reader.cancel().catch(() => {}) }
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (!parseVersion(data?.tag_name)) throw new Error('Invalid release version')
  return releaseInfo(data, repo, version)
}
