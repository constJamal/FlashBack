import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { rejectWindowsReparsePoints } from '../../core/src/restore/windows-attributes'

export type AntigravitySurface = 'app' | 'ide' | 'cli'
const folders: Record<AntigravitySurface, string> = {
  app: 'antigravity', ide: 'antigravity-ide', cli: 'antigravity-cli'
}
const maxBytes = 1024 * 1024
type Decoder = (bytes: Buffer) => string | undefined

/**
 * Read only the documented transcript for this conversation. A decoder must
 * first be verified against the installed surface. Unknown formats stay unavailable.
 * home is injectable for disposable tests; production callers use the OS home.
 */
export async function readAntigravityPrompt(options: {
  surface: AntigravitySurface; conversationId: string; transcriptPath: string
  decode?: Decoder; home?: string
}): Promise<string | undefined> {
  const { surface, conversationId, transcriptPath, decode } = options
  if (!decode || !Object.hasOwn(folders, surface) ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(conversationId) ||
    !isAbsolute(transcriptPath)) return undefined
  const home = resolve(options.home ?? homedir())
  const expected = join(home, '.gemini', folders[surface], 'brain', conversationId,
    '.system_generated', 'logs', 'transcript.jsonl')
  const same = (a: string, b: string) => relative(a, b) === ''
  if (!same(expected, resolve(transcriptPath))) return undefined
  let bytes: Buffer | undefined
  try {
    // Reject links and junctions along the entire path below the trusted home.
    let current = home
    const checked = [home]
    for (const component of relative(home, expected).split(sep)) {
      current = join(current, component)
      const info = await lstat(current)
      if (info.isSymbolicLink()) return undefined
      checked.push(current)
    }
    await rejectWindowsReparsePoints(checked)
    const actual = await realpath(expected)
    if (!same(actual, expected)) return undefined
    const before = await lstat(expected)
    if (!before.isFile() || before.nlink !== 1 || before.size > maxBytes) return undefined
    const file = await open(expected, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      const opened = await file.stat()
      if (opened.dev !== before.dev || opened.ino !== before.ino || opened.size !== before.size) return undefined
      bytes = Buffer.alloc(before.size + 1)
      let offset = 0
      while (offset < bytes.length) {
        const read = await file.read(bytes, offset, bytes.length - offset, offset)
        if (!read.bytesRead) break
        offset += read.bytesRead
      }
      const after = await file.stat()
      if (offset !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs ||
        after.dev !== before.dev || after.ino !== before.ino) return undefined
      const prompt = decode(bytes.subarray(0, offset))
      return typeof prompt === 'string' && prompt.length ? prompt.slice(0, 2000) : undefined
    } finally { await file.close() }
  } catch { return undefined }
  finally { bytes?.fill(0) }
}
