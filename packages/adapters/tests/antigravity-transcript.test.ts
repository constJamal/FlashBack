import { afterEach, expect, it } from 'vitest'
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { readAntigravityPrompt } from '../src/antigravity-transcript'

const homes: string[] = []
const conversationId = '12345678-1234-1234-1234-123456789abc'
async function setup() {
  const home = await mkdtemp(join(tmpdir(), 'flashback-transcript-test-'))
  homes.push(home)
  const transcriptPath = join(home, '.gemini', 'antigravity', 'brain', conversationId,
    '.system_generated', 'logs', 'transcript.jsonl')
  await mkdir(dirname(transcriptPath), { recursive: true })
  await writeFile(transcriptPath, 'synthetic test format')
  return { home, transcriptPath, conversationId, surface: 'app' as const,
    decode: (bytes: Buffer) => bytes.toString('utf8') }
}
afterEach(async () => {
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true })
})
it('requires a verified decoder and the current surface and conversation', async () => {
  const options = await setup()
  expect(await readAntigravityPrompt(options)).toBe('synthetic test format')
  expect(await readAntigravityPrompt({ ...options, decode: undefined })).toBeUndefined()
  expect(await readAntigravityPrompt({ ...options, surface: 'cli' })).toBeUndefined()
  expect(await readAntigravityPrompt({ ...options, conversationId: '../other' })).toBeUndefined()
  expect(await readAntigravityPrompt({ ...options, transcriptPath: join(options.home, 'other.jsonl') })).toBeUndefined()
  expect(await readAntigravityPrompt({ ...options, decode: () => undefined })).toBeUndefined()
})
it('bounds transcript input and output', async () => {
  const options = await setup()
  await writeFile(options.transcriptPath, Buffer.alloc(1024 * 1024 + 1))
  expect(await readAntigravityPrompt(options)).toBeUndefined()
  await writeFile(options.transcriptPath, 'a'.repeat(3000))
  expect(await readAntigravityPrompt(options)).toHaveLength(2000)
})
it('rejects hard links and linked directories', async () => {
  const options = await setup()
  await link(options.transcriptPath, join(options.home, 'other.jsonl'))
  expect(await readAntigravityPrompt(options)).toBeUndefined()
  const second = await setup()
  const logs = dirname(second.transcriptPath)
  const moved = join(second.home, 'moved')
  const { rename } = await import('node:fs/promises')
  await rename(logs, moved)
  await symlink(moved, logs, process.platform === 'win32' ? 'junction' : 'dir')
  expect(await readAntigravityPrompt(second)).toBeUndefined()
})
