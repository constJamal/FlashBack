import { realpath } from 'node:fs/promises'
import { isAbsolute, relative } from 'node:path'
import { parseEvent, type HookEvent, type Receipt } from './contracts'

type Session = { turn?: string; ended: boolean; source?: HookEvent['source']; actions: Map<string, boolean> }
const rejected = (): Receipt => ({ status: 'rejected', durable: false, reason: 'Invalid event, scope or lifecycle' })
export function createReceiver(options: { projectId: string; root: string; source?: 'codex' | 'claude'; attachSessionId?: string; onEvent: (event: HookEvent) => Promise<void | boolean>; getMemoryContext?: () => string | undefined }) {
  const sessions = new Map<string, Session>()
  const seen = new Map<string, { fingerprint: string; durable: boolean }>()
  let queue = Promise.resolve()
  let pending = 0
  async function process(value: unknown): Promise<Receipt> {
    try {
      let event = parseEvent(value)
      // New sources are disabled until their real hook behavior is verified.
      if (event.source !== 'codex' && event.source !== 'claude') return rejected()
      if (event.projectId !== options.projectId || options.source && event.source !== options.source || !isAbsolute(event.cwd)) return rejected()
      const root = await realpath(options.root)
      const cwd = await realpath(event.cwd)
      const path = relative(root, cwd)
      if (path === '..' || path.startsWith('..\\') || path.startsWith('../') || isAbsolute(path)) return rejected()
      const fingerprint = JSON.stringify(event)
      if (seen.has(event.eventId)) return seen.get(event.eventId)!.fingerprint === fingerprint ? { status: 'duplicate', durable: seen.get(event.eventId)!.durable } : rejected()
      if (seen.size >= 4096) seen.delete(seen.keys().next().value!)
      for (const [id, session] of sessions) if (session.ended && id !== event.sessionId) sessions.delete(id)
      const existing = sessions.get(event.sessionId)
      if (existing?.source && existing.source !== event.source) return rejected()
      const state: Session = existing ? { ...existing, actions: new Map(existing.actions) } : { ended: false, actions: new Map() }
      state.source = event.source
      // Claude's observed hooks omit turn_id. Associate only with the single
      // currently open prompt in this session; reject missing or overlapping prompts.
      if (event.source === 'claude' && !event.type.startsWith('session.')) {
        const turnId = event.type === 'prompt.started' ? 'claude-' + event.eventId : state.turn
        if (!turnId) return rejected()
        event = { ...event, turnId }
      }
      const attached = !existing && event.type === 'action.before' && event.sessionId === options.attachSessionId
      if (!existing && (sessions.size >= 8 || (!attached && !['session.started', 'prompt.started'].includes(event.type)))) return rejected()
      if (attached) state.turn = event.turnId
      if (event.type === 'action.before' && event.sessionId === options.attachSessionId && state.turn !== event.turnId && ![...state.actions.values()].includes(false)) {
        state.turn = event.turnId; state.actions.clear()
      }
      if (state.ended) return rejected()
      switch (event.type) {
        case 'session.started': if (existing) return rejected(); break
        case 'prompt.started':
          if (state.turn) return rejected()
          state.turn = event.turnId; state.actions.clear(); break
        case 'action.before':
          if (state.turn !== event.turnId || state.actions.has(event.actionId!) || state.actions.size >= 64) return rejected()
          state.actions.set(event.actionId!, false); break
        case 'action.after':
          if (state.turn !== event.turnId || state.actions.get(event.actionId!) !== false) return rejected()
          state.actions.set(event.actionId!, true); break
        case 'turn.ended':
          if (state.turn !== event.turnId) return rejected()
          if ([...state.actions.values()].includes(false)) event = { ...event, type: 'turn.interrupted' }
          state.turn = undefined; state.actions.clear(); break
        case 'turn.interrupted':
          if (state.turn !== event.turnId) return rejected()
          state.turn = undefined; state.actions.clear(); break
        case 'session.ended': state.ended = true; state.turn = undefined; state.actions.clear(); break
      }
      const durable = await options.onEvent(event) === true
      sessions.set(event.sessionId, state)
      seen.set(event.eventId, { fingerprint, durable })
      const memoryContext = durable && event.type === 'prompt.started' ? options.getMemoryContext?.() : undefined
      return { status: 'received', durable, ...(memoryContext ? { memoryContext } : {}) }
    } catch { return rejected() }
  }
  return {
    count: () => seen.size,
    receive(value: unknown): Promise<Receipt> {
      if (pending >= 32) return Promise.resolve(rejected())
      pending++
      const result = queue.then(() => process(value))
      queue = result.then(() => { pending-- }, () => { pending-- })
      return result
    }
  }
}

