import { it, expect } from 'vitest'
import { normalizeClaude } from '../src/claude'
import { createReceiver } from '../src/receiver'
import type { HookEvent } from '../src/contracts'

it('associates Claude hooks and retains prompt context only on the prompt event', async () => {
  const received: HookEvent[] = []
  const receiver = createReceiver({ projectId: 'p', root: process.cwd(), onEvent: async e => { received.push(e); return true } })
  const hook = (name: string, extra = {}) => normalizeClaude({ hook_event_name: name, session_id: 's', cwd: process.cwd(), prompt: 'private prompt', ...extra }, 'p', process.cwd())!
  expect((await receiver.receive(hook('SessionStart'))).durable).toBe(true)
  expect((await receiver.receive(hook('UserPromptSubmit'))).durable).toBe(true)
  const action = { tool_name: 'Write', tool_use_id: 'toolu_1', tool_input: { file_path: 'a.txt', content: 'private content' } }
  expect((await receiver.receive(hook('PreToolUse', action))).durable).toBe(true)
  expect((await receiver.receive(hook('PostToolUse', action))).durable).toBe(true)
  expect((await receiver.receive(hook('Stop'))).durable).toBe(true)
  expect((await receiver.receive(hook('UserPromptSubmit'))).durable).toBe(true)
  expect((await receiver.receive(hook('Stop'))).durable).toBe(true)
  expect(received[2].paths).toEqual(['a.txt'])
  expect(received[1].turnId).toBe(received[2].turnId)
  expect(received[2].turnId).toBe(received[3].turnId)
  expect(received[5].turnId).not.toBe(received[1].turnId)
  expect(received.filter(e => e.prompt !== undefined).map(e => [e.type, e.prompt]))
    .toEqual([['prompt.started', 'private prompt'], ['prompt.started', 'private prompt']])
  expect(JSON.stringify(received)).not.toContain('private content')
  expect(JSON.stringify(received)).not.toContain('file_path')
  expect(hook('PreToolUse', { ...action, tool_input: { file_path: '../outside' } }).paths).toBeUndefined()
})
