import { expect, it } from 'vitest'
import { mkdtemp, mkdir, readFile, rm, writeFile, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withCandidateCopy } from '../src/main/keep-both-copy'

it('tests changes only in a disposable copy and omits private configuration', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fb-copy-test-'))
  try {
    await mkdir(join(root, '.git'))
    await writeFile(join(root, '.env'), 'private')
    await writeFile(join(root, 'a.txt'), 'current')
    const candidate = { parts: [0], wholeTurn: false, changes: [{
      path: 'a.txt', current: Buffer.from('current'), target: Buffer.from('fixed')
    }] }
    const result = await withCandidateCopy(root, candidate, new AbortController().signal, async copy => {
      expect(await readFile(join(copy, 'a.txt'), 'utf8')).toBe('fixed')
      await expect(access(join(copy, '.env'))).rejects.toThrow()
      await expect(access(join(copy, '.git'))).rejects.toThrow()
      return true
    })
    expect(result).toBe(true)
    expect(await readFile(join(root, 'a.txt'), 'utf8')).toBe('current')
    candidate.changes[0].current = Buffer.from('stale')
    await expect(withCandidateCopy(root, candidate, new AbortController().signal, async () => true)).rejects.toThrow()
  } finally { await rm(root, { recursive: true, force: true }) }
})
