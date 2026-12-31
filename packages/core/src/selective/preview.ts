import { join } from 'node:path'
import { EncryptedVault } from '../storage/encrypted-vault'
import { hashBytes } from '../restore/preview'
import { planSelectiveTurn } from './plan'
import { canEditText, displayText, encodeResolution, inverseMerge } from './merge'

export type Resolution = { path: string; choice: 'keep' | 'before' } | { path: string; choice: 'text'; text: string }
export type SelectiveRow = { path: string; state: 'merged' | 'unchanged' | 'conflict' | 'kept'; reason?: string; editable: boolean; expected: string | null; target: Buffer | null; currentText?: string | null; proposedText?: string | null }
export type SelectivePlan = { turn: string; before: string; after: string; rows: SelectiveRow[]; fingerprint: string; warning: string }
export const dependencyWarning = 'A clean text merge can still break dependencies. Review the result and run your project tests.'

/** Read-only. Resolutions are accepted only for conflicts in this exact plan. */
export async function previewSelective(project: string, store: string, key: Buffer, turn: string, resolutions: Resolution[] = []): Promise<SelectivePlan> {
  if (!Array.isArray(resolutions) || resolutions.length > 1000) throw new Error('Invalid resolutions')
  const choices = new Map<string, Resolution>()
  for (const r of resolutions) {
    if (!r || typeof r.path !== 'string' || !['keep', 'before', 'text'].includes(r.choice) || choices.has(r.path) ||
      (r.choice === 'text' && typeof r.text !== 'string')) throw new Error('Invalid resolution')
    choices.set(r.path, r)
  }
  const plan = await planSelectiveTurn(project, store, key, turn)
  const vault = await EncryptedVault.open(join(store, 'blobs'), key, true)
  const rows: SelectiveRow[] = []
  for (const f of plan.files) {
    const base = f.after ? await vault.get(f.after) : null
    const theirs = f.before ? await vault.get(f.before) : null
    const result = f.problem ? { kind: 'conflict' as const, reason: f.problem } : inverseMerge(base, f.current, theirs, f.structural)
    const choice = choices.get(f.path)
    if (choice && result.kind !== 'conflict') throw new Error('Resolution does not match a conflict')
    choices.delete(f.path)
    if (result.kind === 'conflict') {
      const editable = !f.problem && !f.structural && canEditText(base) && canEditText(theirs) && canEditText(f.current)
      if (choice?.choice === 'keep') rows.push({ path: f.path, state: 'kept', reason: result.reason, editable: false, expected: f.expected, target: f.current })
      else if (choice?.choice === 'before') {
        if (!editable || !theirs) throw new Error('This conflict cannot be restored safely')
        rows.push({ path: f.path, state: 'merged', reason: 'Explicitly selected earlier content', editable,
          expected: f.expected, target: theirs, currentText: displayText(f.current), proposedText: displayText(theirs) })
      }
      else if (choice?.choice === 'text') {
        if (!editable || !f.current) throw new Error('This conflict cannot be edited safely')
        rows.push({ path: f.path, state: 'merged', reason: 'Explicit text resolution', editable, expected: f.expected, target: encodeResolution(f.current, choice.text) })
      } else rows.push({ path: f.path, state: 'conflict', reason: result.reason, editable, expected: f.expected, target: null, currentText: editable ? displayText(f.current) : null })
    } else {
      const hash = result.bytes === null ? null : hashBytes(result.bytes)
      rows.push({ path: f.path, state: hash === f.expected ? 'unchanged' : 'merged', editable: false, expected: f.expected, target: result.bytes,
        currentText: displayText(f.current), proposedText: displayText(result.bytes) })
    }
  }
  if (choices.size) throw new Error('Resolution is outside the selected turn')
  const fingerprint = hashBytes(Buffer.from(JSON.stringify({ turn, before: plan.before, after: plan.after,
    rows: rows.map(r => [r.path, r.state, r.reason, r.expected, r.target === null ? null : hashBytes(r.target)]) })))
  return { turn, before: plan.before, after: plan.after, rows, fingerprint, warning: dependencyWarning }
}
