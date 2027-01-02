export type EventType = 'session.started' | 'prompt.started' | 'action.before' | 'action.after' | 'turn.ended' | 'turn.interrupted' | 'session.ended'
export const agentSources = ['codex', 'claude', 'cursor', 'antigravity-app', 'antigravity-ide', 'antigravity-cli'] as const
export type AgentSource = typeof agentSources[number]
export type HookEvent = {
  version: 1; eventId: string; projectId: string; sessionId: string; source: AgentSource; agentVersion?: string;
  type: EventType; cwd: string; turnId?: string; actionId?: string; failed?: boolean; toolName?: string; targetMatched?: boolean; paths?: string[]; prompt?: string; summary?: string
}
export type Receipt = { status: 'received' | 'duplicate' | 'rejected'; durable: boolean; reason?: string; memoryContext?: string }
export const MAX_FRAME = 16 * 1024
const types = new Set<EventType>(['session.started', 'prompt.started', 'action.before', 'action.after', 'turn.ended', 'turn.interrupted', 'session.ended'])
export function validCandidatePath(p: string): boolean {
  return Boolean(p) && p.length <= 4096 && !/[\\:\x00-\x1f<>"|?*]/.test(p) &&
    p.split('/').every(part => Boolean(part) && part !== '.' && part !== '..' && !/[. ]$/.test(part) &&
      !/^(?:\.git|__proto__|constructor|prototype)$/i.test(part) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))
}
export function parseEvent(value: unknown): HookEvent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid event')
  const event = value as Record<string, unknown>
  const keys = new Set(['version', 'eventId', 'projectId', 'sessionId', 'source', 'agentVersion', 'type', 'cwd', 'turnId', 'actionId', 'failed', 'toolName', 'targetMatched', 'paths', 'prompt', 'summary'])
  if (Object.keys(event).some(key => !keys.has(key)) || Buffer.byteLength(JSON.stringify(event)) > MAX_FRAME) throw new Error('Invalid event')
  for (const key of ['eventId', 'projectId', 'sessionId']) {
    if (typeof event[key] !== 'string' || !/^[a-zA-Z0-9_.:-]{1,128}$/.test(event[key])) throw new Error('Invalid identifier')
  }
  if (event.version !== 1 || !agentSources.includes(event.source as AgentSource) || !types.has(event.type as EventType)) throw new Error('Invalid version or source')
  if (typeof event.cwd !== 'string' || !event.cwd || event.cwd.length > 4096 || /[\u0000-\u001f]/.test(event.cwd)) throw new Error('Invalid path')
  for (const key of ['turnId', 'actionId']) {
    if (event[key] !== undefined && (typeof event[key] !== 'string' || !/^[a-zA-Z0-9_.:-]{1,128}$/.test(event[key]))) throw new Error('Invalid identifier')
  }
  const newSource = event.source !== 'codex' && event.source !== 'claude'
  if (event.agentVersion !== undefined && (typeof event.agentVersion !== 'string' ||
    !/^\d{1,5}\.\d{1,5}\.\d{1,5}(?:-[a-zA-Z0-9.-]{1,48})?$/.test(event.agentVersion))) throw new Error('Invalid agent version')
  if (newSource && !event.agentVersion) throw new Error('Missing agent version')
  if ((event.source === 'codex' || newSource) && !String(event.type).startsWith('session.') && !event.turnId) throw new Error('Missing turn')
  if (String(event.type).startsWith('action.') && !event.actionId) throw new Error('Missing action')
  if (event.failed !== undefined && (event.type !== 'action.after' || typeof event.failed !== 'boolean')) throw new Error('Invalid outcome')
  if (event.prompt !== undefined && (event.type !== 'prompt.started' || typeof event.prompt !== 'string' || event.prompt.length > 2000)) throw new Error('Invalid prompt')
  if (event.summary !== undefined && (event.type !== 'turn.ended' || typeof event.summary !== 'string' || event.summary.length > 600)) throw new Error('Invalid summary')
  if (event.toolName !== undefined && (typeof event.toolName !== 'string' || !/^[a-zA-Z0-9_.:/-]{1,128}$/.test(event.toolName))) throw new Error('Invalid tool')
  if (event.targetMatched !== undefined && (!String(event.type).startsWith('action.') || typeof event.targetMatched !== 'boolean')) throw new Error('Invalid target marker')
  if (event.paths !== undefined && (!String(event.type).startsWith('action.') || !Array.isArray(event.paths) ||
    event.paths.length > 128 || event.paths.some(p => typeof p !== 'string' || !validCandidatePath(p)) ||
    new Set(event.paths).size !== event.paths.length)) throw new Error('Invalid paths')
  return event as HookEvent
}


