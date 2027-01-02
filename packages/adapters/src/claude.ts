import { createHash, randomUUID } from 'node:crypto'
import { isAbsolute, relative, resolve } from 'node:path'
import { parseEvent, validCandidatePath, type EventType, type HookEvent } from './contracts'
import { memoryExcerpt } from './memory-text'

const events: Record<string, EventType> = { SessionStart: 'session.started', UserPromptSubmit: 'prompt.started',
  PreToolUse: 'action.before', PostToolUse: 'action.after', Stop: 'turn.ended', SessionEnd: 'session.ended' }

/** Claude 2.1.104 omits turn_id. The receiver assigns a turn to the open prompt. */
export function normalizeClaude(input: unknown, projectId: string, projectRoot?: string): HookEvent | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid hook')
  const hook = input as Record<string, unknown>
  const type = typeof hook.hook_event_name === 'string' ? events[hook.hook_event_name] : undefined
  if (!type) return undefined
  let paths: string[] | undefined
  if (projectRoot && type.startsWith('action.') && ['Write', 'Edit', 'Read'].includes(String(hook.tool_name)) && typeof hook.cwd === 'string') {
    const input = hook.tool_input as Record<string, unknown> | undefined
    if (typeof input?.file_path === 'string') {
      const path = relative(resolve(projectRoot), resolve(hook.cwd, input.file_path)).replaceAll('\\', '/')
      if (validCandidatePath(path) && !isAbsolute(path)) paths = [path]
    }
  }
  const sessionId = typeof hook.session_id === 'string' ? 'claude:' + hook.session_id : hook.session_id
  const event = { version: 1, source: 'claude', type, projectId, sessionId, cwd: hook.cwd,
    ...(type === 'prompt.started' && typeof hook.prompt === 'string' ? { prompt: hook.prompt.length > 2000 ? hook.prompt.slice(0, 1999) + '…' : hook.prompt } : {}),
    ...(type === 'turn.ended' && typeof hook.last_assistant_message === 'string' ? { summary: memoryExcerpt(hook.last_assistant_message, 600) } : {}),
    ...(type.startsWith('action.') ? { actionId: hook.tool_use_id } : {}),
    ...(type.startsWith('action.') && typeof hook.tool_name === 'string' ? { toolName: hook.tool_name } : {}),
    ...(paths ? { paths } : {}) }
  // Action IDs are stable across retries. Prompt and stop hooks have no event ID.
  const identity = type.startsWith('action.') ? JSON.stringify(event) : randomUUID()
  const eventId = createHash('sha256').update(identity).digest('hex')
  return parseEvent({ ...event, eventId })
}
