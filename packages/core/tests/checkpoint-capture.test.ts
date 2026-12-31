import { it, expect } from 'vitest'
import { mkdtemp, mkdir, writeFile, rm, symlink, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { captureFiles } from '../src/capture/checkpoint-capture'

it('captures supported sample files and reports exclusions and links', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-capture-'))
  try {
    await mkdir(join(root, 'node_modules'))
    await writeFile(join(root, 'node_modules', 'large.txt'), 'skip')
    await writeFile(join(root, 'projet-雪.txt'), 'hello')
    await writeFile(join(root, 'data.sqlite'), 'sqlite fixture')
    await writeFile(join(root, 'binary.bin'), Buffer.from([0, 255, 2]))
    await symlink(tmpdir(), join(root, 'outside'), 'junction')
    const captured: Record<string, Buffer> = {}
    const result = await captureFiles(root, async (name, bytes) => { captured[name] = Buffer.from(bytes); return 'a'.repeat(64) })
    expect(captured['projet-雪.txt'].toString()).toBe('hello')
    expect(captured['binary.bin']).toEqual(Buffer.from([0, 255, 2]))
    expect(result.skipped.map(item => item.path)).toEqual(expect.arrayContaining(['node_modules', 'data.sqlite', 'outside']))
    expect(result.complete).toBe(false)
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('propagates storage failures from nested files instead of reporting success', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-capture-failure-'))
  try {
    await mkdir(join(root, 'nested'))
    await writeFile(join(root, 'nested', 'file.txt'), 'sample')
    await expect(captureFiles(root, async () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }) })).rejects.toThrow('disk full')
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('marks removed files unstable rather than silently accepting a changed path', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-capture-change-'))
  try {
    await writeFile(join(root, 'empty.txt'), '')
    const saved: Buffer[] = []
    const result = await captureFiles(root, async (_name, bytes) => { saved.push(bytes); return 'a'.repeat(64) })
    expect(result.complete).toBe(true)
    expect(saved[0]).toEqual(Buffer.alloc(0))
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('retries a file changed during the read and captures only a stable version', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-capture-retry-'))
  try {
    const path = join(root, 'file.txt'); await writeFile(path, 'before')
    let calls = 0; let saved = ''
    const result = await captureFiles(root, async (_name, bytes) => { saved = bytes.toString(); return 'a'.repeat(64) }, {
      afterRead: async () => { if (calls++ === 0) await writeFile(path, 'after-new-value') }
    })
    expect(calls).toBe(2)
    expect(saved).toBe('after-new-value')
    expect(result.complete).toBe(true)
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('reports a repeatedly changing file as unstable after three attempts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-capture-unstable-'))
  try {
    const path = join(root, 'file.txt'); await writeFile(path, 'first')
    let calls = 0
    const result = await captureFiles(root, async () => { throw new Error('must not save') }, {
      afterRead: async () => { calls++; await writeFile(path, 'changed'.repeat(calls)) }
    })
    expect(calls).toBe(3)
    expect(result.complete).toBe(false)
    expect(result.skipped).toContainEqual({ path: 'file.txt', reason: 'unstable or unreadable' })
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('retries after a file is replaced during a read', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-capture-replaced-'))
  try {
    const path = join(root, 'file.txt'); const replacement = join(tmpdir(), `flashback-replacement-${process.pid}-${Date.now()}`)
    await writeFile(path, 'before'); await writeFile(replacement, 'replacement')
    let calls = 0; let saved = ''
    try {
      const result = await captureFiles(root, async (_name, bytes) => { saved = bytes.toString(); return 'a'.repeat(64) }, {
        afterRead: async () => { if (calls++ === 0) await rename(replacement, path) }
      })
      expect(result.complete).toBe(true)
      expect(saved).toBe('replacement')
      expect(calls).toBe(2)
    } finally { await rm(replacement, { force: true }) }
  } finally { await rm(root, { recursive: true, force: true }) }
})
