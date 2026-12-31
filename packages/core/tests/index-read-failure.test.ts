import { it, expect, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomBytes } from 'node:crypto'

const fault = vi.hoisted(() => ({ enabled: false }))
vi.mock('node:fs/promises', async original => {
  const actual = await original<typeof import('node:fs/promises')>()
  return { ...actual, readFile: async (...args: Parameters<typeof actual.readFile>) => {
    if (fault.enabled && String(args[0]).endsWith('index.enc')) throw Object.assign(new Error('index disappeared during read'), { code: 'ENOENT' })
    return actual.readFile(...args)
  } }
})

it('does not treat a read failure after finding the published index as an empty history', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-index-read-'))
  try {
    const { CheckpointIndex } = await import('../src/storage/checkpoint-index')
    const key = randomBytes(32)
    await (await CheckpointIndex.open(root, key)).commit({ 'saved.txt': 'a'.repeat(64) })
    fault.enabled = true
    await expect(CheckpointIndex.open(root, key)).rejects.toThrow('index disappeared during read')
    fault.enabled = false
    expect(await (await CheckpointIndex.open(root, key)).list()).toHaveLength(1)
  } finally { fault.enabled = false; await rm(root, { recursive: true, force: true }) }
})
