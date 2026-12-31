import { join } from 'node:path'
import { EncryptedVault } from '../storage/encrypted-vault'
import { planSelectiveTurn } from '../selective/plan'
import { inverseMerge, inversePieces } from '../selective/merge'
import { hashBytes, type RestoreOperation } from '../restore/preview'
import { protectOperations } from '../restore/prepare'
import { transact, type Boundary } from '../restore/transaction'

type File = { path: string; base: Buffer | null; before: Buffer | null; current: Buffer | null; structural?: boolean; count: number }
export type KeepPlan = { turn: string; fingerprint: string; files: File[]; pieces: Array<{ file: number; part: number }> }
export type KeepCandidate = { parts: number[]; wholeTurn: boolean; changes: Array<{ path: string; current: Buffer | null; target: Buffer | null }> }
const digest = (b: Buffer | null) => b === null ? null : hashBytes(b)

/** Read-only planning. The selective planner checks attribution, links and exclusions. */
export async function planKeepBoth(project: string, store: string, key: Buffer, turn: string): Promise<KeepPlan> {
  const plan = await planSelectiveTurn(project, store, key, turn)
  const vault = await EncryptedVault.open(join(store, 'blobs'), key, true)
  const files: File[] = [], pieces: KeepPlan['pieces'] = []
  for (const f of plan.files) {
    if (f.problem) throw new Error('A changed file is excluded or unavailable.')
    const base = f.after ? await vault.get(f.after) : null
    const before = f.before ? await vault.get(f.before) : null
    const split = base && before && !f.structural ? inversePieces(base, before) : null
    const count = split?.count || 1
    if (count > 1000 || pieces.length + count > 2000) throw new Error('Too many changes to search.')
    const index = files.length
    files.push({ path: f.path, base, before, current: f.current, structural: f.structural, count })
    for (let part = 0; part < count; part++) pieces.push({ file: index, part })
  }
  const fingerprint = hashBytes(Buffer.from(JSON.stringify([turn, plan.before, plan.after,
    files.map(f => [f.path, digest(f.base), digest(f.before), digest(f.current), f.structural, f.count])])))
  return { turn, fingerprint, files, pieces }
}

export function makeKeepCandidate(plan: KeepPlan, parts: number[], wholeTurn = false): KeepCandidate | null {
  if (!parts.length || new Set(parts).size !== parts.length || parts.some(i => !Number.isInteger(i) || !plan.pieces[i])) return null
  const changes: KeepCandidate['changes'] = []
  for (const [index, file] of plan.files.entries()) {
    const selected = parts.filter(i => plan.pieces[i].file === index).map(i => plan.pieces[i].part)
    if (!selected.length) continue
    let target = file.before
    if (file.base && file.before && !file.structural) {
      const partial = inversePieces(file.base, file.before, selected)
      if (partial) target = partial.bytes
      else if (selected.length !== file.count) return null
    }
    const merged = inverseMerge(file.base, file.current, target, file.structural)
    if (merged.kind !== 'merged') return null
    if (digest(merged.bytes) !== digest(file.current)) changes.push({ path: file.path, current: file.current, target: merged.bytes })
  }
  return changes.length ? { parts: [...parts], wholeTurn, changes } : null
}
export type SearchResult = { candidate: KeepCandidate | null; attempts: number; limited: boolean; inconclusive: boolean }
/** Search by number of removed pieces, then try the whole turn as a labelled fallback. */
export async function searchKeepBoth(plan: KeepPlan, evaluate: (c: KeepCandidate) => Promise<'pass' | 'fail' | 'inconclusive'>,
  options: { attempts?: number; milliseconds?: number } = {}): Promise<SearchResult> {
  const limit = Math.min(32, Math.max(1, options.attempts ?? 24))
  const deadline = Date.now() + Math.min(120000, Math.max(1, options.milliseconds ?? 90000))
  let attempts = 0, inconclusive = false, limited = false
  async function tryParts(parts: number[], whole: boolean) {
    if (attempts >= limit || Date.now() >= deadline) { limited = true; return null }
    const candidate = makeKeepCandidate(plan, parts, whole)
    if (!candidate) return null
    attempts++
    let result: 'pass' | 'fail' | 'inconclusive'
    try { result = await evaluate(candidate) } catch { result = 'inconclusive' }
    if (result === 'inconclusive') inconclusive = true
    return result === 'pass' ? candidate : null
  }
  const n = plan.pieces.length
  // Reserve the last attempt for the whole-turn fallback.
  async function combinations(start: number, chosen: number[], size: number): Promise<KeepCandidate | null> {
    if (attempts >= limit - 1 || Date.now() >= deadline) { limited = true; return null }
    if (chosen.length === size) return tryParts(chosen, false)
    for (let i = start; i <= n - (size - chosen.length); i++) {
      const found = await combinations(i + 1, [...chosen, i], size)
      if (found) return found
      if (attempts >= limit - 1 || Date.now() >= deadline) break
    }
    return null
  }
  for (let size = 1; size < n && size <= 4; size++) {
    const candidate = await combinations(0, [], size)
    if (candidate) return { candidate, attempts, limited, inconclusive }
    if (limited) break
  }
  if (n > 5) limited = true
  const candidate = n ? await tryParts(Array.from({ length: n }, (_, i) => i), true) : null
  return { candidate, attempts, limited, inconclusive }
}

/** Apply only the previously tested selection, after a fresh plan and explicit confirmation. */
export async function applyKeepBoth(project: string, store: string, key: Buffer, plan: KeepPlan,
  candidate: KeepCandidate, confirmed: boolean, boundary?: Boundary) {
  if (confirmed !== true) throw new Error('Confirmation required.')
  const fresh = await planKeepBoth(project, store, key, plan.turn)
  if (fresh.fingerprint !== plan.fingerprint) throw new Error('Files changed. Search again.')
  const selected = makeKeepCandidate(fresh, candidate.parts, candidate.wholeTurn)
  if (!selected) throw new Error('The proposed change is no longer safe.')
  const vault = await EncryptedVault.open(join(store, 'blobs'), key)
  const changes: RestoreOperation[] = []
  for (const c of selected.changes) {
    const target = c.target === null ? null : await vault.put(c.target)
    if (target && !(await vault.get(target)).equals(c.target!)) throw new Error('Content verification failed.')
    changes.push({ path: c.path, expected: digest(c.current), target,
      action: target === null ? 'delete' : c.current === null ? 'create' : 'overwrite' })
  }
  const protectedChanges = await protectOperations(project, store, key, changes)
  return transact(project, store, key, protectedChanges.safety, protectedChanges.changes, protectedChanges.originals, 'restore', boundary)
}
