import { appendFileSync, readFileSync, statSync } from 'node:fs'
import { createHmac } from 'node:crypto'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

// Diagnostic output is deliberately restricted to fixed field names and types.
const fields = ['hookEventName','hook_event_name','event','conversationId','rootConversationId',
  'session_id','sessionId','conversation_id','generation_id','generationId','turn_id','turnId',
  'tool_call_id','toolCallId','tool_use_id','tool_name','toolName','toolCall','tool_input',
  'toolInput','tool_output','toolOutput','cwd','workspacePaths','workspace_roots','transcriptPath',
  'artifactDirectoryPath','prompt','lastUserInput','invocationNum','initialNumSteps','fullyIdle',
  'continuationActive','stepIdx','error','result','file_path','filePath','command','status',
  'modelName','cursor_version','version','permission_mode','id','name','args','path','filePath','workspace_roots']
const ids = ['conversationId','rootConversationId','session_id','sessionId','conversation_id',
  'generation_id','generationId','turn_id','turnId','tool_call_id','toolCallId','tool_use_id']
const kind = value => value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value
const knownTools = new Set(['Write','Edit','Delete','Shell','Read','run_command','write_to_file','replace_file_content','view_file'])
const knownEvents = new Set(['SessionStart','PreInvocation','PostInvocation','PreToolUse','PostToolUse','Stop',
  'postToolUse','postToolUseFailure','afterFileEdit','afterShellExecution','stop'])
// Preserve useful structure without copying text, commands, paths or transcripts.
// The per-probe salt is never included in the output or committed.
export function sanitizeFixture(payload, salt) {
  const pseudonym = value => createHmac('sha256',salt).update(value).digest('hex').slice(0,24)
  const walk = (value, key, depth) => {
    if (value === null) return null
    if (typeof value === 'boolean') return value
    if (typeof value === 'number') return ['invocationNum','initialNumSteps','stepIdx'].includes(key) && Number.isSafeInteger(value) ? value : 0
    if (typeof value === 'string') {
      if (ids.includes(key) || key === 'id') return 'id-' + pseudonym(value)
      if (['cwd','workspacePaths','workspace_roots','transcriptPath','artifactDirectoryPath','file_path','filePath','path'].includes(key))
        return 'path-' + pseudonym(value)
      if (['tool_name','toolName','name'].includes(key) && knownTools.has(value)) return value
      if (['hookEventName','hook_event_name'].includes(key) && knownEvents.has(value)) return value
      return '[redacted]'
    }
    if (depth >= 4) return Array.isArray(value) ? [] : {}
    if (Array.isArray(value)) return value.slice(0,8).map(v => walk(v,key,depth+1))
    if (value && typeof value === 'object')
      return Object.fromEntries(fields.filter(k => Object.hasOwn(value,k)).map(k => [k,walk(value[k],k,depth+1)]))
    return null
  }
  return walk(payload,'',0)
}
export function summarize(payload, salt) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { valid: false }
  const shape = Object.fromEntries(fields.filter(k => Object.hasOwn(payload,k)).map(k => [k,kind(payload[k])]))
  const nested = {}
  for (const k of ['toolCall','tool_input','toolInput']) {
    const v = payload[k]
    if (v && typeof v === 'object' && !Array.isArray(v))
      nested[k] = Object.fromEntries(fields.filter(n => Object.hasOwn(v,n)).map(n => [n,kind(v[n])]))
  }
  const identities = {}
  for (const k of ids) {
    if (typeof payload[k] === 'string' && payload[k].length <= 1024)
      identities[k] = createHmac('sha256',salt).update(payload[k]).digest('hex').slice(0,24)
  }
  if (typeof payload.toolCall?.id === 'string' && payload.toolCall.id.length <= 1024)
    identities.toolCallId = createHmac('sha256',salt).update(payload.toolCall.id).digest('hex').slice(0,24)
  const flags = {}
  for (const k of ['fullyIdle','continuationActive']) if (typeof payload[k] === 'boolean') flags[k] = payload[k]
  if (Number.isSafeInteger(payload.invocationNum)) flags.invocationNum = payload.invocationNum
  const tool = payload.tool_name ?? payload.toolName ?? payload.toolCall?.name
  return { valid: true, shape, nested, identities, flags, ...(knownTools.has(tool) ? { tool } : {}) }
}

async function main(args) {
  const [surface,event,folder] = args
  const allowed = {
    cursor: ['postToolUse','postToolUseFailure','afterFileEdit','afterShellExecution','stop'],
    'antigravity-app': ['SessionStart','PreInvocation','PostInvocation','PreToolUse','PostToolUse','Stop'],
    'antigravity-ide': ['SessionStart','PreInvocation','PostInvocation','PreToolUse','PostToolUse','Stop'],
    'antigravity-cli': ['SessionStart','PreInvocation','PostInvocation','PreToolUse','PostToolUse','Stop']
  }
  if (!allowed[surface]?.includes(event) || !folder) throw new Error('Invalid probe arguments')
  const keyFile = join(folder,'probe-salt')
  if (statSync(keyFile).size !== 32) throw new Error('Invalid probe')
  const salt = readFileSync(keyFile)
  let size = 0
  const chunks = []
  for await (const chunk of process.stdin) {
    size += chunk.length
    if (size > 1024 * 1024) throw new Error('Input limit')
    chunks.push(chunk)
  }
  const payload = JSON.parse(Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/,''))
  const row = { surface, event, ...summarize(payload,salt), fixture: sanitizeFixture(payload,salt) }
  appendFileSync(join(folder,'events.jsonl'),JSON.stringify(row)+'\n',{ mode: 0o600 })
  // Empty response requests no policy changes. Cursor permission hooks are not installed.
  process.stdout.write('{}')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(() => { process.stdout.write('{}'); process.exitCode = 1 })
}
