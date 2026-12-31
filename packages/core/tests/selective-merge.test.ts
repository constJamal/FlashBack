import { expect, it } from 'vitest'
import { inverseMerge } from '../src/selective/merge'
import { dependencyWarning } from '../src/selective/preview'
import { runInNewContext } from 'node:vm'

const b = (s: string) => Buffer.from(s)
function merged(base: Buffer, ours: Buffer, theirs: Buffer, expected: Buffer) {
  const result = inverseMerge(base, ours, theirs)
  expect(result.kind).toBe('merged')
  if (result.kind === 'merged') expect(result.bytes).toEqual(expected)
}
it('preserves independent adjacent edits and rejects overlap and ambiguous repeated lines', () => {
  merged(b('a\nb\nc\n'), b('a\nb\nC\n'), b('a\nB\nc\n'), b('a\nB\nC\n'))
  expect(inverseMerge(b('a\nb\n'), b('a\nC\n'), b('a\nB\n')).kind).toBe('conflict')
  expect(inverseMerge(b('x\nx\ny\n'), b('x\ny\n'), b('x\nx\nY\n')).kind).toBe('conflict')
  expect(inverseMerge(b('a\0'), b('b\0'), b('c\0')).kind).toBe('conflict')
  expect(inverseMerge(null, b('later'), b('old')).kind).toBe('conflict')
  expect(inverseMerge(b('a'), b('later'), null, true).kind).toBe('conflict')
  expect(inverseMerge(b('a\0'), b('a\0'), b('old\0'))).toEqual({ kind: 'merged', bytes: b('old\0') })
})
it('preserves BOM, Unicode and exact line endings in UTF-8 and UTF-16', () => {
  for (const encoding of ['utf8', 'utf16le', 'utf16be'] as const) {
    const encode = (s: string) => {
      const data = Buffer.from(s, encoding === 'utf8' ? 'utf8' : 'utf16le')
      if (encoding === 'utf16be') data.swap16()
      return Buffer.concat([Buffer.from(encoding === 'utf8' ? [239,187,191] : encoding === 'utf16le' ? [255,254] : [254,255]), data])
    }
    merged(encode('α\r\nβ\r\nγ\n'), encode('α\r\nβ\r\n🌍\n'), encode('α\r\n猫\r\nγ\n'), encode('α\r\n猫\r\n🌍\n'))
  }
})
it('preserves exact independent later edits across generated sequences', () => {
  let seed = 123456789
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed }
  for (let trial = 0; trial < 200; trial++) {
    const values = Array.from({ length: 3 + random() % 28 }, () => random())
    const lines = values.map((v, i) => `${i}:${v}\n`)
    const i = random() % (lines.length - 1), j = i + 1
    const ours = [...lines], theirs = [...lines], expected = [...lines]
    ours[j] = 'later\n'; theirs[i] = 'before\n'; expected[i] = 'before\n'; expected[j] = 'later\n'
    const result = inverseMerge(b(lines.join('')), b(ours.join('')), b(theirs.join('')))
    expect(result.kind).toBe('merged')
    if (result.kind === 'merged') expect(result.bytes).toEqual(b(expected.join('')))
  }
})

it('warns when a clean merge removes a dependency used by later code', () => {
  const before = b('// setup\n// entry\n')
  const after = b('function helper() { return 42 }\n// entry\n')
  const current = b('function helper() { return 42 }\n// entry\nhelper()\n')
  const result = inverseMerge(after, current, before)
  expect(result.kind).toBe('merged')
  if (result.kind !== 'merged' || !result.bytes) throw new Error('Expected merge')
  expect(result.bytes).toEqual(b('// setup\n// entry\nhelper()\n'))
  expect(() => runInNewContext(result.bytes!.toString())).toThrow()
  expect(dependencyWarning).toMatch(/can still break dependencies/)
})

it('handles creation and deletion only while the recorded state still matches', () => {
  expect(inverseMerge(b('created'), b('created'), null)).toEqual({ kind: 'merged', bytes: null })
  expect(inverseMerge(null, null, b('deleted'))).toEqual({ kind: 'merged', bytes: b('deleted') })
  expect(inverseMerge(b('created'), b('later edit'), null).kind).toBe('conflict')
  expect(inverseMerge(null, b('new file'), b('deleted')).kind).toBe('conflict')
})
