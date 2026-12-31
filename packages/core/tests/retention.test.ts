import { expect, it } from 'vitest'
import { previewRetention } from '../src/storage/retention'
import type { Checkpoint } from '../src/storage/checkpoint-index'

const record = (id: string, parent: string | null, pinned = false): Checkpoint => ({ version: 1, id, parent, pinned, createdAt: '2026-01-01', files: { [`${id}.txt`]: 'a'.repeat(64) }, deleted: [] })

it('preserves pinned checkpoints and the ancestors of retained checkpoints', () => {
  const entries = [record('old', null), record('kept-parent', null), record('latest', 'kept-parent'), record('pinned', null, true)]
  expect(previewRetention(entries, 1).remove).toEqual(['old'])
  expect(previewRetention(entries, 1).reachableBlobs).toEqual(['a'.repeat(64)])
})

it('fails closed for invalid records, missing parents and cyclic ancestry', () => {
  expect(() => previewRetention([record('x', 'missing')], 1)).toThrow()
  expect(() => previewRetention([record('a', 'b'), record('b', 'a')], 1)).toThrow()
  expect(() => previewRetention([record('x', null), record('x', null)], 1)).toThrow()
  expect(() => previewRetention([record('x', null)], -1)).toThrow()
  expect(() => previewRetention([{ ...record('x', null), size: -1 }], 1)).toThrow()
  expect(() => previewRetention([{ ...record('x', null), deleted: ['../escape'] }], 1)).toThrow()
})

it('previews only records outside the newest 20 unpinned and pinned ancestry', () => {
  const entries = Array.from({ length: 25 }, (_, i) => record(`record-${i}`, null))
  entries[0].pinned = true
  entries[24].parent = entries[1].id
  expect(previewRetention(entries, 20).remove).toEqual(['record-2', 'record-3', 'record-4'])
})
