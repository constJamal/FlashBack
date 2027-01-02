import { connect } from 'node:net'
import { MAX_FRAME, type Receipt } from '../../adapters/src/contracts'

export async function sendEvent(pipe: string, token: string, event: unknown, timeoutMs = 2000): Promise<Receipt> {
  if (!/^\\\\\.\\pipe\\flashback-[a-f0-9]{36}$/.test(pipe)) throw new Error('Local helper unavailable')
  const body = Buffer.from(JSON.stringify({ token, event }))
  if (body.length > MAX_FRAME) throw new Error('Request exceeds limit')
  return new Promise((resolve, reject) => {
    const socket = connect(pipe)
    let data = Buffer.alloc(0)
    let finished = false
    const finish = (error?: Error, receipt?: Receipt) => {
      if (finished) return
      finished = true; clearTimeout(timer); socket.destroy()
      if (error) reject(error); else resolve(receipt!)
    }
    const timer = setTimeout(() => finish(new Error('Local helper unavailable or timed out')), timeoutMs)
    socket.once('connect', () => { const header = Buffer.alloc(4); header.writeUInt32LE(body.length); socket.write(Buffer.concat([header, body])) })
    socket.on('error', () => finish(new Error('Local helper unavailable')))
    socket.once('end', () => finish(new Error('Local helper unavailable')))
    socket.on('data', chunk => {
      if (data.length + chunk.length > MAX_FRAME + 4) return finish(new Error('Reply exceeds limit'))
      data = Buffer.concat([data, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)])
      if (data.length < 4) return
      const length = data.readUInt32LE(0)
      if (!length || length > MAX_FRAME) return finish(new Error('Invalid reply'))
      if (data.length < length + 4) return
      try {
        const reply = JSON.parse(data.subarray(4, length + 4).toString('utf8'))
        if (!['received', 'duplicate', 'rejected'].includes(reply.status) || typeof reply.durable !== 'boolean' ||
          reply.memoryContext !== undefined && (typeof reply.memoryContext !== 'string' || reply.memoryContext.length > 4000)) throw new Error('Invalid reply')
        finish(undefined, reply)
      } catch { finish(new Error('Invalid reply')) }
    })
  })
}

