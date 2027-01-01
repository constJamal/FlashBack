import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
// The probe is a standalone Node script and must remain runnable without a build.
// @ts-expect-error The JavaScript diagnostic script has no generated declarations.
import { sanitizeFixture, summarize } from '../../../scripts/agent-probe.mjs'

describe('agent probe privacy', () => {
  it('retains shapes and pseudonymous IDs only', () => {
    const secret = 'private-prompt-and-key'
    const result = summarize({ prompt: secret, lastUserInput: secret, cwd: secret,
      transcriptPath: secret, conversationId: secret, toolCall: { name: secret, args: secret },
      tool_input: { command: secret }, error: secret, fullyIdle: true, invocationNum: 2,
      [secret]: secret }, Buffer.alloc(32,1))
    expect(JSON.stringify(result)).not.toContain(secret)
    expect(result.shape.prompt).toBe('string')
    expect(result.flags).toEqual({ fullyIdle: true, invocationNum: 2 })
    expect(result.identities.conversationId).toHaveLength(24)
    expect(summarize({ conversationId: secret },Buffer.alloc(32,2)).identities.conversationId)
      .not.toBe(result.identities.conversationId)
  })
  it('rejects non-object payloads', () => {
    expect(summarize(null,Buffer.alloc(32))).toEqual({ valid: false })
    expect(summarize([],Buffer.alloc(32))).toEqual({ valid: false })
  })
  it('redacts nested fixture text and preserves only safe identifiers and known tool names', () => {
    const fixture = sanitizeFixture({ conversationId: 'private-id', prompt: 'private prompt',
      toolCall: { id: 'private-id', name: 'run_command', args: { command: 'private command' } },
      workspacePaths: ['private path'], unknown: 'private value' }, Buffer.alloc(32, 1))
    expect(JSON.stringify(fixture)).not.toContain('private')
    expect(fixture.conversationId).toBe(fixture.toolCall.id)
    expect(fixture.toolCall.name).toBe('run_command')
    expect(fixture).not.toHaveProperty('unknown')
  })
  it('writes only sanitized data through the real probe process', () => {
    const folder = mkdtempSync(join(tmpdir(), 'flashback-probe-test-'))
    try {
      writeFileSync(join(folder, 'probe-salt'), Buffer.alloc(32, 5))
      const run = spawnSync(process.execPath, [resolve('scripts/agent-probe.mjs'), 'antigravity-cli', 'PreToolUse', folder], {
        input: JSON.stringify({ conversationId: 'private-id', lastUserInput: 'private prompt',
          toolCall: { name: 'run_command', args: 'private command' }, cwd: 'private path' }), encoding: 'utf8' })
      expect(run.status).toBe(0)
      expect(run.stdout).toBe('{}')
      const record = readFileSync(join(folder, 'events.jsonl'), 'utf8')
      expect(record).not.toContain('private')
      expect(JSON.parse(record)).toMatchObject({ surface: 'antigravity-cli', event: 'PreToolUse', tool: 'run_command' })
    } finally { rmSync(folder, { recursive: true, force: true }) }
  })
})
