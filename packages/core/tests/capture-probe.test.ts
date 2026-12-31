import { it, expect } from 'vitest'
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { scanProbe } from '../src/capture-probe'

it('detects the first added file after an empty baseline', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-empty-'))
  try {
    const before = await scanProbe(root)
    await writeFile(join(root, 'new.txt'), 'new')
    expect((await scanProbe(root, before.hashes)).result.changedFiles).toBe(1)
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('measures synthetic files in memory and detects changed versions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-probe-'))
  try {
    await writeFile(join(root, 'first.txt'), 'before')
    await mkdir(join(root, 'nested'))
    await writeFile(join(root, 'nested', 'binary.bin'), Buffer.from([0, 255, 1]))
    const first = await scanProbe(root)
    expect(first.result).toMatchObject({ files: 2, bytes: 9, stable: true })
    await writeFile(join(root, 'first.txt'), 'after')
    const next = await scanProbe(root, first.hashes)
    expect(next.result.changedFiles).toBe(1)
    expect(next.result.stable).toBe(true)
    await symlink(tmpdir(), join(root, 'outside'), 'junction')
    const linked = await scanProbe(root)
    expect(linked.result.stable).toBe(false)
    expect(linked.result.files).toBe(2)
    await writeFile(join(root, '..notes'), 'legal file')
    expect((await scanProbe(root)).hashes.has('..notes')).toBe(true)
  } finally { await rm(root, { recursive: true, force: true }) }
})
