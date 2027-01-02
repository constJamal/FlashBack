import { createHash } from 'node:crypto'
import { isAbsolute, relative, resolve } from 'node:path'
import { parseEvent, validCandidatePath, type HookEvent, type EventType } from './contracts'
import { memoryExcerpt } from './memory-text'
const events: Record<string, EventType> = { SessionStart: 'session.started', UserPromptSubmit: 'prompt.started', PreToolUse: 'action.before', PostToolUse: 'action.after', Stop: 'turn.ended', Interrupt: 'turn.interrupted', SessionEnd: 'session.ended' }

// Only recognize a single literal PowerShell file operation. Never retain the
// command or infer paths from arbitrary shell syntax. Other commands remain gaps.
function literalPowerShellPath(command: string): string | undefined {
  if (command.length > 16384 || /[\x00-\x1f]/.test(command)) return undefined
  const path = "(?:'([A-Za-z0-9_ .\\\\/\\-]+)'|([A-Za-z0-9_./\\\\-]+))"
  const read = new RegExp('^\\s*Get-Content\\s+-LiteralPath\\s+' + path + '\\s*$', 'i').exec(command)
  if (read) return read[1] ?? read[2]
  const write = new RegExp("^\\s*Set-Content\\s+-LiteralPath\\s+" + path + "\\s+-Value\\s+'[^'\\r\\n]*'(?:\\s+-NoNewline)?\\s*$", 'i').exec(command)
  return write ? write[1] ?? write[2] : undefined
}

export function normalizeCodex(input: unknown, projectId: string, expectedSample?: string, projectRoot?: string): HookEvent | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid hook')
  const hook = input as Record<string, unknown>
  const type = typeof hook.hook_event_name === 'string' ? events[hook.hook_event_name] : undefined
  if (!type) return undefined
  let targetMatched = false
  if (expectedSample && hook.tool_name === 'apply_patch' && typeof hook.cwd === 'string') {
    const args = hook.tool_input as Record<string, unknown> | string | undefined
    const patch = typeof args === 'string' ? args : typeof args?.command === 'string' ? args.command : typeof args?.input === 'string' ? args.input : ''
    const paths = [...patch.matchAll(/^\*\*\* (Add|Update|Delete) File: (.+)\r?$/gm)]
    targetMatched = paths.length === 1 && paths[0][1] === 'Update' && !/^\*\*\* Move to:/m.test(patch) && resolve(hook.cwd, paths[0][2].trim()).toLowerCase() === resolve(expectedSample).toLowerCase()
  }
  let paths: string[] | undefined
  if (projectRoot && type.startsWith('action.') && hook.tool_name === 'apply_patch' && typeof hook.cwd === 'string') {
    const input = hook.tool_input as Record<string, unknown> | string | undefined
    const patch = typeof input === 'string' ? input : typeof input?.command === 'string' ? input.command : typeof input?.input === 'string' ? input.input : ''
    const matches = [...patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)\r?$/gm)]
    if (matches.length && matches.length <= 128 && !/^\*\*\* Move to:/m.test(patch)) {
      const candidates = matches.map(m => relative(resolve(projectRoot), resolve(hook.cwd as string, m[1].trim())).replaceAll('\\', '/'))
      if (candidates.every(p => validCandidatePath(p) && !isAbsolute(p))) paths = [...new Set(candidates)]
    }
  }
  if (projectRoot && process.platform === 'win32' && type.startsWith('action.') && hook.tool_name === 'Bash' && typeof hook.cwd === 'string') {
    const input = hook.tool_input as Record<string, unknown> | undefined
    const path = typeof input?.command === 'string' ? literalPowerShellPath(input.command) : undefined
    if (path) {
      const candidate = relative(resolve(projectRoot), resolve(hook.cwd, path)).replaceAll('\\', '/')
      if (validCandidatePath(candidate) && !isAbsolute(candidate)) paths = [candidate]
    }
  }
  const event = {
    version: 1, source: 'codex', type, projectId, sessionId: hook.session_id, cwd: hook.cwd,
    ...(!type.startsWith('session.') ? { turnId: hook.turn_id } : {}),
    ...(type === 'prompt.started' && typeof hook.prompt === 'string' ? { prompt: hook.prompt.length > 2000 ? hook.prompt.slice(0, 1999) + '…' : hook.prompt } : {}),
    ...(type === 'turn.ended' && typeof hook.last_assistant_message === 'string' ? { summary: memoryExcerpt(hook.last_assistant_message, 600) } : {}),
    ...(type.startsWith('action.') ? { actionId: hook.tool_use_id } : {}),
    ...(type.startsWith('action.') && typeof hook.tool_name === 'string' ? { toolName: hook.tool_name } : {}),
    ...(type.startsWith('action.') && expectedSample ? { targetMatched } : {}),
    ...(paths ? { paths } : {})
  }
  const eventId = createHash('sha256').update(JSON.stringify(event)).digest('hex')
  return parseEvent({ ...event, eventId })
}

