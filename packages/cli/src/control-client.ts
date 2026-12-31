import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { connect } from 'node:net'
import { join } from 'node:path'
import { MAX_FRAME } from '../../adapters/src/contracts'
import { minimalEnvironment, windowsPowerShell } from './environment'

const run = promisify(execFile)
export async function readControlBinding(profile: string) {
  const { stdout } = await run(windowsPowerShell(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-File',
    join(profile, 'control-protection.ps1'), '-Mode', 'ReadControl', '-Binding', join(profile, 'control-binding.dpapi')],
    { windowsHide: true, timeout: 10000, maxBuffer: 32768, env: minimalEnvironment() })
  const value = JSON.parse(stdout) as { pipe?: unknown; token?: unknown }
  if (typeof value.pipe !== 'string' || !/^\\\\\.\\pipe\\flashback-[a-f0-9]{36}$/.test(value.pipe) ||
    typeof value.token !== 'string' || !/^[a-f0-9]{64}$/.test(value.token)) throw new Error('Flashback is unavailable.')
  return { pipe: value.pipe, token: value.token }
}

export async function sendControl(binding: { pipe: string; token: string }, event: object): Promise<Record<string, unknown>> {
  if (!/^\\\\\.\\pipe\\flashback-[a-f0-9]{36}$/.test(binding.pipe) || !/^[a-f0-9]{64}$/.test(binding.token)) throw new Error('Invalid local connection.')
  const body = Buffer.from(JSON.stringify({ token: binding.token, event }))
  if (body.length > MAX_FRAME) throw new Error('Request is too large.')
  return new Promise((resolve, reject) => {
    const socket = connect(binding.pipe)
    let data = Buffer.alloc(0), done = false
    const finish = (error?: Error, result?: Record<string, unknown>) => {
      if (done) return
      done = true; clearTimeout(timer); socket.destroy()
      if (error) reject(error); else resolve(result!)
    }
    const unavailable = () => finish(new Error('Flashback is unavailable or rejected the request. Open the desktop app and try again.'))
    const timer = setTimeout(unavailable, 185000)
    socket.once('connect', () => { const header = Buffer.alloc(4); header.writeUInt32LE(body.length); socket.write(Buffer.concat([header, body])) })
    socket.on('error', unavailable); socket.once('end', unavailable)
    socket.on('data', chunk => {
      if (data.length + chunk.length > MAX_FRAME + 4) return unavailable()
      data = Buffer.concat([data, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)])
      if (data.length < 4) return
      const size = data.readUInt32LE()
      if (!size || size > MAX_FRAME) return unavailable()
      if (data.length < size + 4) return
      try {
        const result = JSON.parse(data.subarray(4, size + 4).toString('utf8'))
        if (!result || typeof result !== 'object' || result.status === 'rejected') return unavailable()
        finish(undefined, result)
      } catch { unavailable() }
    })
  })
}
