import { expect, it } from 'vitest'
import { testedVersion } from '../src/versions'
import { parseRun } from '../../cli/src/commands'
import { resolve } from 'node:path'

it('recognizes only the separately tested agent versions', () => {
  expect(testedVersion('codex', 'codex-cli 0.180.0-alpha.5')).toBe('0.180.0-alpha.5')
  expect(testedVersion('claude', '2.1.104 (Claude Code)')).toBe('2.1.104')
  expect(testedVersion('codex', '2.1.104 (Claude Code)')).toBeNull()
  expect(testedVersion('claude', '2.1.105 (Claude Code)')).toBeNull()
})
it('requires an explicit executable and project for file-only runs', () => {
  expect(parseRun(['run', '--project', '.', '--', 'agent.exe', 'hello'])).toEqual({
    project: resolve('.'), executable: 'agent.exe', args: ['hello']
  })
  expect(() => parseRun(['run', '--', 'agent.exe'])).toThrow()
})
