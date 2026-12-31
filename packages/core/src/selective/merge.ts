import { TextDecoder } from 'node:util'

type Encoding = 'utf8' | 'utf16le' | 'utf16be'
type Text = { lines: string[]; encoding: Encoding; bom: boolean }
type Edit = { start: number; end: number; lines: string[] }
export type Merge = { kind: 'merged'; bytes: Buffer | null } | { kind: 'conflict'; reason: string }
const equal = (a: Buffer | null, b: Buffer | null) => a === null ? b === null : b !== null && a.equals(b)

function decode(bytes: Buffer): Text | null {
  let encoding: Encoding = 'utf8', offset = 0
  if (bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))) offset = 3
  else if (bytes[0] === 0xff && bytes[1] === 0xfe) { encoding = 'utf16le'; offset = 2 }
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) { encoding = 'utf16be'; offset = 2 }
  try {
    const label = encoding === 'utf8' ? 'utf-8' : encoding === 'utf16le' ? 'utf-16le' : 'utf-16be'
    const text = new TextDecoder(label, { fatal: true, ignoreBOM: true }).decode(bytes.subarray(offset))
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)) return null
    return { encoding, bom: offset > 0, lines: text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) ?? [] }
  } catch { return null }
}
function encode(lines: string[], text: Text): Buffer {
  const value = lines.join('')
  const data = Buffer.from(value, text.encoding === 'utf8' ? 'utf8' : 'utf16le')
  if (text.encoding === 'utf16be') data.swap16()
  const bom = text.encoding === 'utf8' ? [0xef, 0xbb, 0xbf] : text.encoding === 'utf16le' ? [0xff, 0xfe] : [0xfe, 0xff]
  return text.bom ? Buffer.concat([Buffer.from(bom), data]) : data
}

/** Explicit user-edited text retains the current file's encoding and BOM. */
export function encodeResolution(current: Buffer, text: string): Buffer {
  const format = decode(current)
  if (!format || current.length > 256 * 1024 || Buffer.byteLength(text) > 256 * 1024 ||
    /^(?:<{7}|={7}|>{7})(?:\s|$)/m.test(text) || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text))
    throw new Error('Unsupported resolution or conflict markers')
  return encode([text], format)
}
export function displayText(bytes: Buffer | null): string | null {
  if (!bytes || bytes.length > 64 * 1024) return null
  const format = decode(bytes)
  return format ? format.lines.join('') : null
}
export function canEditText(bytes: Buffer | null): boolean {
  return bytes !== null && bytes.length <= 256 * 1024 && decode(bytes) !== null
}

/** Split the inverse change into independently selectable, unambiguous line edits. */
export function inversePieces(base: Buffer, before: Buffer, selected?: number[]): { count: number; bytes: Buffer } | null {
  if (base.length > 256 * 1024 || before.length > 256 * 1024) return null
  const b = decode(base), t = decode(before)
  if (!b || !t || b.encoding !== t.encoding || b.bom !== t.bom) return null
  const changes = edits(b.lines, t.lines)
  if (!changes) return null
  const wanted = selected === undefined ? new Set(changes.map((_, i) => i)) : new Set(selected)
  if ([...wanted].some(i => !Number.isInteger(i) || i < 0 || i >= changes.length)) return null
  const lines: string[] = []
  let cursor = 0
  for (const [i, edit] of changes.entries()) {
    if (!wanted.has(i)) continue
    lines.push(...b.lines.slice(cursor, edit.start), ...edit.lines)
    cursor = edit.end
  }
  lines.push(...b.lines.slice(cursor))
  return { count: changes.length, bytes: encode(lines, b) }
}

/** Reject ambiguous optimal alignments instead of choosing between repeated lines. */
function edits(base: string[], next: string[]): Edit[] | null {
  const n = base.length, m = next.length, w = m + 1
  if (n > 2000 || m > 2000 || (n + 1) * w > 1_000_000) return null
  const suffix = new Uint32Array((n + 1) * w), prefix = new Uint32Array((n + 1) * w)
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
    suffix[i*w+j] = base[i] === next[j] ? 1 + suffix[(i+1)*w+j+1] : Math.max(suffix[(i+1)*w+j], suffix[i*w+j+1])
  for (let i = 0; i < n; i++) for (let j = 0; j < m; j++)
    prefix[(i+1)*w+j+1] = base[i] === next[j] ? 1 + prefix[i*w+j] : Math.max(prefix[i*w+j+1], prefix[(i+1)*w+j])
  let possible = 0
  for (let i = 0; i < n; i++) for (let j = 0; j < m; j++)
    if (base[i] === next[j] && prefix[i*w+j] + 1 + suffix[(i+1)*w+j+1] === suffix[0]) possible++
  if (possible !== suffix[0]) return null
  const result: Edit[] = []
  let i = 0, j = 0, start = 0, from = 0
  while (i < n && j < m) {
    if (base[i] === next[j]) {
      if (i !== start || j !== from) result.push({ start, end: i, lines: next.slice(from, j) })
      i++; j++; start = i; from = j
    } else if (suffix[(i+1)*w+j] >= suffix[i*w+j+1]) i++
    else j++
  }
  if (start !== n || from !== m) result.push({ start, end: n, lines: next.slice(from) })
  return result
}
function overlaps(a: Edit, b: Edit) {
  if (a.start === a.end && b.start === b.end) return a.start === b.start
  if (a.start === a.end) return a.start > b.start && a.start < b.end
  if (b.start === b.end) return b.start > a.start && b.start < a.end
  return a.start < b.end && b.start < a.end
}

/** Base = after the turn, ours = current, theirs = before the turn. */
export function inverseMerge(base: Buffer | null, ours: Buffer | null, theirs: Buffer | null, structural = false): Merge {
  if (equal(ours, theirs)) return { kind: 'merged', bytes: ours }
  if (equal(ours, base)) return { kind: 'merged', bytes: theirs }
  const conflict = (reason: string): Merge => ({ kind: 'conflict', reason })
  if (structural || !base || !ours || !theirs) return conflict('A file was created, removed or renamed and changed again')
  if (base.length > 256 * 1024 || ours.length > 256 * 1024 || theirs.length > 256 * 1024) return conflict('Changed file exceeds the text merge limit')
  const b = decode(base), o = decode(ours), t = decode(theirs)
  if (!b || !o || !t) return conflict('Binary or unsupported encoding changed again')
  if (b.encoding !== o.encoding || b.encoding !== t.encoding || b.bom !== o.bom || b.bom !== t.bom) return conflict('File encoding changed')
  const left = edits(b.lines, o.lines), right = edits(b.lines, t.lines)
  if (!left || !right) return conflict('Repeated lines or a large comparison make the merge ambiguous')
  const combined = [...left]
  for (const edit of right) {
    if (left.some(x => x.start === edit.start && x.end === edit.end && JSON.stringify(x.lines) === JSON.stringify(edit.lines))) continue
    if (left.some(x => overlaps(x, edit))) return conflict('Later edits overlap the changes being undone')
    combined.push(edit)
  }
  combined.sort((a, b) => a.start - b.start || a.end - b.end)
  const lines: string[] = []
  let cursor = 0
  for (const edit of combined) { lines.push(...b.lines.slice(cursor, edit.start), ...edit.lines); cursor = edit.end }
  lines.push(...b.lines.slice(cursor))
  return { kind: 'merged', bytes: encode(lines, b) }
}
