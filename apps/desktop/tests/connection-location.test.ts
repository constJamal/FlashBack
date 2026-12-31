import { expect, it } from 'vitest'
import { canResumeConnection, type ConnectionRecord } from '../src/main/connection-record'

it('requires reconnection when a portable executable moves or an old record lacks its location', () => {
  const record: ConnectionRecord = { version: 1, connected: true, source: 'codex', command: 'hook', original: null, executable: 'C:\\A\\FlashbackCore.exe' }
  expect(canResumeConnection(record, 'codex', 'hook', record.executable!)).toBe(true)
  expect(canResumeConnection(record, 'codex', 'hook', 'C:\\B\\FlashbackCore.exe')).toBe(false)
  expect(canResumeConnection({ ...record, executable: undefined }, 'codex', 'hook', record.executable!)).toBe(false)
  expect(canResumeConnection(record, 'claude', 'hook', record.executable!)).toBe(false)
})
