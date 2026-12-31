import { it, expect } from 'vitest'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { CheckpointIndex } from '../src/storage/checkpoint-index'

it('stores checkpoint paths, ancestry and deleted files encrypted across reopen', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-index-'))
  const key = randomBytes(32)
  try {
    const index = await CheckpointIndex.open(root, key)
    const first = await index.commit({ 'private-path/secret.txt': 'a'.repeat(64) })
    const second = await index.commit({ 'new.txt': 'b'.repeat(64) })
    expect(second.parent).toBe(first.id)
    expect(second.deleted).toEqual(['private-path/secret.txt'])
    const reopened = await CheckpointIndex.open(root, key)
    expect(await reopened.list()).toEqual([first, second])
    for (const name of await readdir(root)) expect((await readFile(join(root, name))).includes(Buffer.from('private-path'))).toBe(false)
    await expect(CheckpointIndex.open(root, randomBytes(32))).rejects.toThrow()
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('rejects paths that escape or are ambiguous on Windows', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-index-path-'))
  try {
    const index = await CheckpointIndex.open(root, randomBytes(32))
    for (const path of ['../escape', 'C:\\outside', 'folder/../escape', 'file:stream', '/absolute', 'folder\\file', '__proto__']) {
      await expect(index.commit({ [path]: 'a'.repeat(64) })).rejects.toThrow()
    }
    expect(await index.list()).toEqual([])
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('preserves concurrent commits from separate instances in the same process', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-index-concurrent-'))
  const key = randomBytes(32)
  try {
    const first = await CheckpointIndex.open(root, key)
    const second = await CheckpointIndex.open(root, key)
    await Promise.all([first.commit({ 'one.txt': 'a'.repeat(64) }), second.commit({ 'two.txt': 'b'.repeat(64) })])
    const entries = await (await CheckpointIndex.open(root, key)).list()
    expect(entries).toHaveLength(2)
    expect(entries[1].parent).toBe(entries[0].id)
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('rejects tampered index data and preserves the previous published index on an interrupted temporary write', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-index-recovery-'))
  const key = randomBytes(32)
  try {
    const index = await CheckpointIndex.open(root, key)
    const checkpoint = await index.commit({ 'one.txt': 'a'.repeat(64) })
    await writeFile(join(root, '.index-interrupted'), Buffer.from('incomplete encrypted write'))
    expect(await (await CheckpointIndex.open(root, key)).list()).toEqual([checkpoint])
    const path = join(root, 'index.enc')
    const bytes = await readFile(path); bytes[bytes.length - 1] ^= 1
    await writeFile(path, bytes)
    await expect(CheckpointIndex.open(root, key)).rejects.toThrow()
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('persists checkpoint capture status and skipped-file reasons without exposing them', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-index-status-'))
  const key = randomBytes(32)
  try {
    const index = await CheckpointIndex.open(root, key)
    const entry = await index.commit({ 'sample.txt': 'a'.repeat(64) }, { status: 'complete-with-warnings', skipped: [{ path: 'private-link', reason: 'link excluded' }], size: 7 })
    const saved = (await (await CheckpointIndex.open(root, key)).list())[0]
    expect(saved).toEqual(entry)
    expect(saved.status).toBe('complete-with-warnings')
    expect(saved.skipped).toEqual([{ path: 'private-link', reason: 'link excluded' }])
    expect((await readFile(join(root, 'index.enc'))).includes(Buffer.from('private-link'))).toBe(false)
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('persists pin and unpin across reopen without changing checkpoint content', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-index-pin-'))
  const key = randomBytes(32)
  try {
    const index = await CheckpointIndex.open(root, key)
    const saved = await index.commit({ 'sample.txt': 'a'.repeat(64) })
    await index.setPinned(saved.id, true)
    const reopened = await CheckpointIndex.open(root, key)
    expect(await reopened.list()).toEqual([{ ...saved, pinned: true }])
    await reopened.setPinned(saved.id, false)
    expect(await (await CheckpointIndex.open(root, key)).list()).toEqual([saved])
    await expect(reopened.setPinned('missing', true)).rejects.toThrow('not found')
  } finally { await rm(root, { recursive: true, force: true }) }
})
