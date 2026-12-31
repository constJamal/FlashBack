import { it, expect } from 'vitest'
import { spawnSync } from 'node:child_process'
import { minimalEnvironment } from '../src/environment'

it('warns and lets the agent continue without leaking a hook payload when the app is unavailable', () => {
  const payload = { hook_event_name: 'PreToolUse', session_id: 's1', turn_id: 't1', tool_use_id: 'a1', cwd: process.cwd(), prompt: 'PRIVATE-MARKER', tool_input: { command: 'PRIVATE-MARKER' } }
  const result = spawnSync(process.execPath, ['--import', 'tsx', 'packages/cli/src/hook-helper.ts'], {
    input: JSON.stringify(payload), encoding: 'utf8', timeout: 10000,
    env: { ...minimalEnvironment(), FLASHBACK_PROJECT_ID: 'p1', FLASHBACK_PIPE: '\\\\.\\pipe\\flashback-' + '0'.repeat(36), FLASHBACK_TOKEN: '0'.repeat(64) }
  })
  expect(result.status).toBe(0)
  expect(result.stderr).toContain('not protected')
  expect(result.stdout + result.stderr).not.toContain('PRIVATE-MARKER')
})

