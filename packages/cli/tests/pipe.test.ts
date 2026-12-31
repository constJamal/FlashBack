import { describe, it, expect } from 'vitest'
import { fileURLToPath } from 'node:url'
import { connect } from 'node:net'
import { startPipeServer } from '../../../apps/desktop/src/main/pipe-server'
import { sendEvent } from '../src/pipe-client'
import type { HookEvent } from '../../adapters/src/contracts'

const scriptPath = fileURLToPath(new URL('../../../apps/desktop/src/main/pipe-broker.ps1', import.meta.url))
const event: HookEvent = { version: 1, eventId: 'p1', projectId: 'test-project', sessionId: 's1', source: 'codex', type: 'prompt.started', cwd: process.cwd(), turnId: 't1' }
describe.skipIf(process.platform !== 'win32')('restricted Windows pipe', () => {
  it('finishes cleanup if the broker terminated before close', async () => {
    let unavailable = false
    const server = await startPipeServer({ projectId: 'test-project', root: process.cwd(), scriptPath, onUnavailable: () => { unavailable = true }, onEvent: async () => {} })
    process.kill(server.pid)
    await new Promise(resolve => setTimeout(resolve, 250))
    const result = await Promise.race([server.close().then(() => 'closed'), new Promise(resolve => setTimeout(() => resolve('hung'), 1000))])
    expect(result).toBe('closed')
    expect(unavailable).toBe(true)
  }, 90000)
  it('round trips only authorized valid events, waits for handler and deduplicates', async () => {
    let processed = 0
    const server = await startPipeServer({ projectId: 'test-project', root: process.cwd(), scriptPath, onEvent: async () => { await new Promise(resolve => setTimeout(resolve, 40)); processed++ } })
    try {
      expect((await sendEvent(server.pipe, 'wrong', event)).status).toBe('rejected')
      expect((await sendEvent(server.pipe, server.token, { ...event, projectId: 'wrong' })).status).toBe('rejected')
      expect((await sendEvent(server.pipe, server.token, { junk: 'secret' })).status).toBe('rejected')
      expect(await sendEvent(server.pipe, server.token, event)).toEqual({ status: 'received', durable: false })
      expect(processed).toBe(1)
      expect((await sendEvent(server.pipe, server.token, event)).status).toBe('duplicate')
      expect(processed).toBe(1)
      await expect(sendEvent(server.pipe, server.token, { huge: 'x'.repeat(20000) })).rejects.toThrow('limit')
      await new Promise<void>((resolve, reject) => {
        const socket = connect(server.pipe)
        socket.on('error', (error: NodeJS.ErrnoException) => ['EPIPE', 'ECONNRESET'].includes(error.code ?? '') ? resolve() : reject(error))
        socket.on('connect', () => { const header = Buffer.alloc(4); header.writeUInt32LE(20000); socket.write(header) })
        socket.on('close', () => resolve())
      })
      expect((await sendEvent(server.pipe, server.token, event)).status).toBe('duplicate')
    } finally { await server.close() }
    await expect(sendEvent(server.pipe, server.token, event, 150)).rejects.toThrow('unavailable')
  }, 90000)
  it('bounds a stalled client and accepts a subsequent request', async () => {
    const server = await startPipeServer({ projectId: 'test-project', root: process.cwd(), scriptPath, onEvent: async () => {} })
    try {
      await new Promise<void>((resolve, reject) => {
        const socket = connect(server.pipe)
        socket.on('error', (error: NodeJS.ErrnoException) => ['EPIPE', 'ECONNRESET'].includes(error.code ?? '') ? resolve() : reject(error))
        socket.once('connect', () => socket.write(Buffer.from([1])))
        socket.once('close', () => resolve())
      })
      expect((await sendEvent(server.pipe, server.token, event)).status).toBe('received')
    } finally { await server.close() }
  }, 90000)
})
