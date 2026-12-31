import { expect, it } from 'vitest'
import { randomBytes } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCheckpoint } from '../src/capture/checkpoint-operation'
import { CheckpointIndex } from '../src/storage/checkpoint-index'
import { compareHistory, diffLines, DIFF_BYTES, validDiffRequest } from '../src/history/diff'

it('compares text, binary, encodings, creations, deletions and working files read-only', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fb-diff-')), project = join(root, 'project'), store = join(root, 'store'), key = randomBytes(32)
  try {
    await mkdir(project)
    await writeFile(join(project, 'a.txt'), 'one\r\ntwo\r\n')
    await writeFile(join(project, 'gone.txt'), 'gone')
    await writeFile(join(project, 'binary.bin'), Buffer.from([0, 255, 1]))
    await writeFile(join(project, 'utf16.txt'), Buffer.concat([Buffer.from([255, 254]), Buffer.from('hello', 'utf16le')]))
    await createCheckpoint(project, store, key)
    await writeFile(join(project, 'a.txt'), 'one\nchanged\nextra\n')
    await unlink(join(project, 'gone.txt')); await writeFile(join(project, 'new.txt'), '<script>alert(1)</script>')
    await writeFile(join(project, 'large.txt'), Buffer.alloc(DIFF_BYTES + 1, 97))
    await createCheckpoint(project, store, key)
    const entries = await (await CheckpointIndex.open(join(store, 'index'), key)).list()
    const request = (path: string) => ({ checkpoint: entries[1].id, path, comparison: 'parent' as const })
    const diff = await compareHistory(project, store, key, request('a.txt'))
    expect(diff.left?.endings).toBe('CRLF'); expect(diff.right?.endings).toBe('LF')
    expect(diff.rows.map(r => r.kind)).toEqual(['equal', 'changed', 'added'])
    expect((await compareHistory(project, store, key, request('gone.txt'))).rows[0].kind).toBe('removed')
    expect((await compareHistory(project, store, key, request('new.txt'))).rows[0].after).toBe('<script>alert(1)</script>')
    expect((await compareHistory(project, store, key, request('binary.bin'))).state).toBe('binary')
    expect((await compareHistory(project, store, key, request('utf16.txt'))).right?.encoding).toBe('UTF-16 LE')
    expect((await compareHistory(project, store, key, request('large.txt'))).state).toBe('limited')
    await writeFile(join(project, 'a.txt'), 'working')
    const working = await compareHistory(project, store, key, { ...request('a.txt'), comparison: 'working' })
    expect(working.rows.some(row => row.after === 'working')).toBe(true)
    expect(await readFile(join(project, 'a.txt'), 'utf8')).toBe('working')
    expect((await compareHistory(project, store, key, { ...request('a.txt'), comparison: 'checkpoint', other: entries[0].id })).state).toBe('text')
    expect(validDiffRequest({ ...request('a.txt'), path: '../outside' })).toBe(false)
    const blob = join(store, 'blobs', entries[1].files['a.txt'])
    await writeFile(blob, Buffer.alloc(32))
    expect((await compareHistory(project, store, key, request('a.txt'))).state).toBe('unavailable')
  } finally { key.fill(0); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) }
})
it('bounds diff work and preserves line numbers', () => {
  expect(diffLines(['a', 'b'], ['a', 'c'])).toEqual([
    { kind: 'equal', left: 1, right: 1, before: 'a', after: 'a' },
    { kind: 'changed', left: 2, right: 2, before: 'b', after: 'c' }
  ])
  expect(diffLines(Array(2000).fill('a'), Array(2000).fill('b'))).toBeNull()
  expect(diffLines([], [])).toEqual([])
})

it('rejects malformed comparison requests and unsafe paths before reading storage', async () => {
  const id = '12345678-1234-1234-1234-123456789abc'
  const valid = { checkpoint: id, path: 'a.txt', comparison: 'parent' }
  expect(validDiffRequest(valid)).toBe(true)
  for (const request of [
    null, [], { ...valid, checkpoint: '../index' }, { ...valid, path: '../outside' },
    { ...valid, path: 'C:/outside' }, { ...valid, path: '.git/config' },
    { ...valid, path: 'a/../../outside' }, { ...valid, other: id },
    { ...valid, comparison: 'checkpoint', other: 'invalid' }, { ...valid, key: 'unexpected' }
  ]) {
    expect(validDiffRequest(request)).toBe(false)
    await expect(compareHistory('unused', 'unused', Buffer.alloc(32), request as never)).rejects.toThrow('Invalid comparison')
  }
})
