import { randomUUID } from 'node:crypto'
import { readPrivateRecord, writePrivateRecord } from '../storage/private-record'

export type ReplayAction = { kind: 'click'; selector: string } | { kind: 'input'; selector: string; value: string } |
  { kind: 'navigate'; url: string }
export type ProtectedCheck = {
  id: string; name: string; start: string; url: string; actions: ReplayAction[];
  success: { selector: string; text?: string }; verifiedAt: string; last?: { turn: string; state: CheckState; attribution: 'turn' | 'uncertain' | 'unattributed' }
}
export type CheckState = 'passed' | 'failed' | 'flaky' | 'inconclusive' | 'build-failed'
export type ProtectionRecord = { version: 1; checks: ProtectedCheck[] }
export const emptyProtection = (): ProtectionRecord => ({ version: 1, checks: [] })

/** Limit replay to the exact local origin, including its port. */
export function localUrl(value: string, origin?: string): URL {
  if (typeof value !== 'string' || value.length > 4096) throw new Error('Invalid address')
  const url = new URL(value)
  if (!['http:', 'https:'].includes(url.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.username || url.password || (origin && url.origin !== origin)) throw new Error('Only the selected local address is allowed')
  return url
}
export function validSelector(s: unknown): s is string {
  return typeof s === 'string' && s.length > 0 && s.length <= 1024 &&
    /^(?:[a-z][a-z0-9-]*(?::nth-of-type\([1-9][0-9]{0,4}\))?)(?: > [a-z][a-z0-9-]*(?::nth-of-type\([1-9][0-9]{0,4}\))?)*$/i.test(s)
}
export function validateProtection(value: unknown): ProtectionRecord {
  const v = value as ProtectionRecord
  if (!v || v.version !== 1 || !Array.isArray(v.checks) || v.checks.length > 100) throw new Error('Invalid protection record')
  const ids = new Set<string>()
  for (const c of v.checks) {
    if (!c || !/^[a-f0-9-]{36}$/.test(c.id) || ids.has(c.id) || typeof c.name !== 'string' || !c.name.trim() || c.name.length > 120 ||
      typeof c.start !== 'string' || !c.start.trim() || /[\r\n\x00]/.test(c.start) || c.start.length > 2048 ||
      typeof c.verifiedAt !== 'string' || !/^[a-f0-9-]{36}$/.test(c.verifiedAt) || !Array.isArray(c.actions) || c.actions.length > 200 ||
      !c.success || !validSelector(c.success.selector) || (c.success.text !== undefined && (typeof c.success.text !== 'string' || c.success.text.length > 500)))
      throw new Error('Invalid protected check')
    ids.add(c.id)
    const origin = localUrl(c.url).origin
    for (const a of c.actions) {
      if (!a || (a.kind === 'navigate' ? !localUrl(a.url, origin) : a.kind === 'click' ? !validSelector(a.selector) :
        a.kind === 'input' ? !validSelector(a.selector) || typeof a.value !== 'string' || a.value.length > 8192 : true))
        throw new Error('Invalid replay action')
    }
    if (c.last && (!/^[a-zA-Z0-9_.:-]{1,128}$/.test(c.last.turn) ||
      !['passed', 'failed', 'flaky', 'inconclusive', 'build-failed'].includes(c.last.state) ||
      !['turn', 'uncertain', 'unattributed'].includes(c.last.attribution))) throw new Error('Invalid check result')
  }
  return v
}
export async function readProtection(root: string, key: Buffer) {
  return await readPrivateRecord(root, 'protection.enc', key, validateProtection) ?? emptyProtection()
}
export async function writeProtection(root: string, key: Buffer, value: ProtectionRecord) {
  await writePrivateRecord(root, 'protection.enc', key, value, validateProtection)
}
export function newCheck(input: Omit<ProtectedCheck, 'id' | 'last'>): ProtectedCheck {
  const c = { ...input, id: randomUUID() }
  validateProtection({ version: 1, checks: [c] })
  return c
}
export type ReplayResult = 'passed' | 'failed' | 'build-failed' | 'inconclusive'
export type Replay = (check: ProtectedCheck) => Promise<ReplayResult>
/** A failed first run must fail again before it can implicate a turn. */
export async function verifyCheck(check: ProtectedCheck, replay: Replay): Promise<CheckState> {
  let first: ReplayResult
  try { first = await replay(check) } catch { return 'inconclusive' }
  if (first !== 'failed') return first
  try {
    const second = await replay(check)
    return second === 'failed' ? 'failed' : second === 'passed' ? 'flaky' : second
  } catch { return 'inconclusive' }
}
export function attributeCheck(before: CheckState | undefined, after: CheckState, complete: boolean, overlapping: boolean) {
  if (!complete || overlapping || !before) return 'uncertain' as const
  return before === 'passed' && after === 'failed' ? 'turn' as const : 'unattributed' as const
}
export function sameProtectedState(a: { files: Record<string, string>; skipped?: Array<{ path: string; reason: string }> } | undefined,
  b: { files: Record<string, string>; skipped?: Array<{ path: string; reason: string }> } | undefined): boolean {
  if (!a || !b) return false
  const files = (x: typeof a) => JSON.stringify(Object.entries(x.files).sort(([p], [q]) => p.localeCompare(q)))
  const skipped = (x: typeof a) => JSON.stringify([...(x.skipped ?? [])].sort((p, q) => p.path.localeCompare(q.path)))
  return files(a) === files(b) && skipped(a) === skipped(b)
}
