import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { lstat, open, readFile, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { parseEvent, type HookEvent } from '../../../adapters/src/contracts'

type Action = { id: string; tool?: string; before: string | null; after: string | null; startedAt: string; endedAt?: string; failed?: boolean }
export type AgentTurn = { id: string; startedAt: string; endedAt?: string; prompt?: string; summary?: string; before: string | null; after: string | null; status: 'active' | 'complete' | 'incomplete'; reasons: string[]; actions: Action[] }
type Session = { id: string; startedAt: string; endedAt?: string; turns: AgentTurn[] }
export type AgentHistory = { version: 1; sessions: Session[]; seen: Array<{ id: string; fingerprint: string; durable?: boolean }>; unknown?: Array<{ checkpoint: string; at: string; files: string[] }> }
export type CaptureEvidence = { checkpoint: string | null; verified: boolean }
const empty = (): AgentHistory => ({ version: 1, sessions: [], seen: [] })
const validId = (s: unknown) => typeof s === 'string' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(s)
const checkpointId = (s: unknown) => s === null || typeof s === 'string' && /^[a-f0-9-]{36}$/.test(s)
function validate(h: AgentHistory) {
  if (!h || h.version !== 1 || !Array.isArray(h.sessions) || !Array.isArray(h.seen) ||
    (h.unknown !== undefined && (!Array.isArray(h.unknown) || h.unknown.some(e => !checkpointId(e.checkpoint) || !e.checkpoint ||
      typeof e.at !== 'string' || !Array.isArray(e.files) || e.files.some(p => typeof p !== 'string')))) ||
    h.seen.some(e => !validId(e.id) || !/^[a-f0-9]{64}$/.test(e.fingerprint) || e.durable !== undefined && typeof e.durable !== 'boolean') ||
    h.sessions.some(s => !validId(s.id) || !Array.isArray(s.turns) || s.turns.some(t =>
      !validId(t.id) || (t.prompt !== undefined && (typeof t.prompt !== 'string' || t.prompt.length > 2000)) ||
      (t.summary !== undefined && (typeof t.summary !== 'string' || t.summary.length > 600)) ||
      !['active','complete','incomplete'].includes(t.status) || !checkpointId(t.before) || !checkpointId(t.after) ||
      !Array.isArray(t.reasons) || !Array.isArray(t.actions) || t.actions.some(a => !validId(a.id) || !checkpointId(a.before) || !checkpointId(a.after)))))
    throw new Error('Invalid agent history')
}
export async function readAgentHistory(root: string, key: Buffer): Promise<AgentHistory> {
  const path = join(root, 'agent-history.enc')
  let info
  try { info = await lstat(path) } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return empty(); throw error }
  if (!info.isFile() || info.isSymbolicLink() || info.size < 32 || info.size > 16 * 1024 * 1024) throw new Error('Invalid agent history')
  const bytes = await readFile(path)
  if (bytes.subarray(0, 4).toString() !== 'FBA1') throw new Error('Invalid agent history')
  const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(4, 16))
  cipher.setAAD(Buffer.from('flashback-agent-history-v1')); cipher.setAuthTag(bytes.subarray(-16))
  const history = JSON.parse(Buffer.concat([cipher.update(bytes.subarray(16, -16)), cipher.final()]).toString('utf8')) as AgentHistory
  validate(history); return history
}
/** Caller holds the app storage queue. Publish only after the encrypted file is flushed. */
export async function writeAgentHistory(root: string, key: Buffer, history: AgentHistory) {
  validate(history)
  const nonce = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(Buffer.from('flashback-agent-history-v1'))
  const data = Buffer.concat([Buffer.from('FBA1'), nonce, cipher.update(JSON.stringify(history)), cipher.final(), cipher.getAuthTag()])
  if (data.length > 16 * 1024 * 1024) throw new Error('Agent history size limit')
  const temp = join(root, '.agent-history-' + randomBytes(16).toString('hex'))
  try {
    const file = await open(temp, 'wx', 0o600)
    try { await file.writeFile(data); await file.sync() } finally { await file.close() }
    await rename(temp, join(root, 'agent-history.enc'))
  } finally { await unlink(temp).catch(() => {}) }
}
function incomplete(turn: AgentTurn, reason: string) {
  turn.status = 'incomplete'
  if (!turn.reasons.includes(reason)) turn.reasons.push(reason)
}
/** Mutates an in-memory copy. The caller must persist it before acknowledging. */
export function applyAgentEvent(history: AgentHistory, raw: HookEvent, evidence: CaptureEvidence, now = new Date().toISOString()): boolean {
  const event = parseEvent(raw)
  if (!checkpointId(evidence.checkpoint)) throw new Error('Invalid checkpoint')
  const fingerprint = createHash('sha256').update(JSON.stringify(event)).digest('hex')
  const duplicate = history.seen.find(e => e.id === event.eventId)
  if (duplicate) { if (duplicate.fingerprint !== fingerprint) throw new Error('Conflicting event'); return false }
  if (history.seen.length >= 100000) throw new Error('History capacity reached')
  let session = history.sessions.find(s => s.id === event.sessionId)
  if (!session) {
    session = { id: event.sessionId, startedAt: now, turns: [] }; history.sessions.push(session)
    if (event.type !== 'session.started' && event.type !== 'prompt.started') {
      history.seen.push({ id: event.eventId, fingerprint }); return false
    }
  }
  let turn = session.turns.find(t => t.id === event.turnId)
  if (event.type === 'prompt.started' && !turn) {
    turn = { id: event.turnId!, startedAt: now, ...(event.prompt !== undefined ? { prompt: event.prompt } : {}), before: evidence.verified ? evidence.checkpoint : null, after: null, status: 'active', reasons: [], actions: [] }
    session.turns.push(turn)
    if (!turn.before) incomplete(turn, 'Before state was not verified')
    for (const other of history.sessions.flatMap(s => s.turns)) {
      if (other !== turn && !other.endedAt) { incomplete(other, 'Overlapping turns'); incomplete(turn, 'Overlapping turns') }
    }
  } else if (event.type === 'session.ended') {
    session.endedAt = now
    for (const item of session.turns.filter(t => !t.endedAt)) { incomplete(item, 'Session ended before turn completion'); item.endedAt = now }
  } else if (event.type !== 'session.started') {
    if (!turn || turn.endedAt) {
      if (turn) incomplete(turn, 'Out-of-order event')
      history.seen.push({ id: event.eventId, fingerprint }); return false
    }
    if (event.type === 'action.before') {
      if (turn.actions.some(a => !a.endedAt)) incomplete(turn, 'Overlapping actions')
      if (turn.actions.some(a => a.id === event.actionId)) incomplete(turn, 'Repeated action')
      else turn.actions.push({ id: event.actionId!, tool: event.toolName, before: evidence.verified ? evidence.checkpoint : null, after: null, startedAt: now })
      if (!evidence.verified || !evidence.checkpoint) incomplete(turn, 'Before state was not verified')
    } else if (event.type === 'action.after') {
      const action = turn.actions.find(a => a.id === event.actionId && !a.endedAt)
      if (!action) incomplete(turn, 'Missing action start')
      else { action.after = evidence.verified ? evidence.checkpoint : null; action.endedAt = now; action.failed = event.failed }
      if (!evidence.verified || !evidence.checkpoint) incomplete(turn, 'After state was not verified')
    } else if (event.type === 'turn.ended' || event.type === 'turn.interrupted') {
      turn.after = evidence.verified ? evidence.checkpoint : null; turn.endedAt = now
      if (event.type === 'turn.ended' && event.summary) turn.summary = event.summary
      if (event.type === 'turn.interrupted') incomplete(turn, 'Turn interrupted')
      if (!turn.after || turn.actions.some(a => !a.endedAt || !a.before || !a.after)) incomplete(turn, 'Missing verified capture')
      if (!turn.reasons.length) turn.status = 'complete'
    }
  }
  history.seen.push({ id: event.eventId, fingerprint })
  return true
}
/** A restart cannot establish what happened while the app was offline. */
export function interruptOpenTurns(history: AgentHistory) {
  for (const session of history.sessions) for (const turn of session.turns) if (!turn.endedAt) {
    incomplete(turn, 'Flashback restarted during this turn'); turn.endedAt = new Date().toISOString()
  }
}

/** A filesystem notification alone cannot identify the writer. */
export function recordUnknownChanges(history: AgentHistory, checkpoint: string, files: string[]) {
  if (!checkpointId(checkpoint)) throw new Error('Invalid checkpoint')
  ;(history.unknown ??= []).push({ checkpoint, files, at: new Date().toISOString() })
  for (const session of history.sessions) for (const turn of session.turns) if (!turn.endedAt)
    incomplete(turn, 'Unattributed filesystem changes during this turn')
}
export function historyUsesCheckpoint(history: AgentHistory, id: string) {
  return Boolean(history.unknown?.some(entry => entry.checkpoint === id) ||
    history.sessions.some(session => session.turns.some(turn => turn.before === id || turn.after === id ||
      turn.actions.some(action => action.before === id || action.after === id))))
}
