import { spawn } from 'node:child_process'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createInterface } from 'node:readline'
import { createReceiver } from '../../../../packages/adapters/src/receiver'
import { MAX_FRAME, type HookEvent } from '../../../../packages/adapters/src/contracts'
import { minimalEnvironment, windowsPowerShell } from '../../../../packages/cli/src/environment'

// Cold Windows Server runners can take about 30 seconds to compile the
// broker's C# code. Keep the startup bounded while allowing that first run.
export const BROKER_STARTUP_TIMEOUT_MS = 120000

export async function startPipeServer(options: { projectId: string; root: string; scriptPath: string; source?: 'codex' | 'claude'; attachSessionId?: string; token?: string; onUnavailable?: () => void; onEvent: (event: HookEvent) => Promise<void | boolean>; getMemoryContext?: () => string | undefined; onControl?: (event: unknown) => Promise<object> }) {
  if (process.platform !== 'win32') throw new Error('Windows required')
  const name = `flashback-${randomBytes(18).toString('hex')}`
  const token = options.token ?? randomBytes(32).toString('hex')
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('Invalid transport token')
  const receiver = createReceiver(options)
  const child = spawn(windowsPowerShell(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', options.scriptPath, name, String(process.pid), ...(options.onControl ? ['180'] : [])], { windowsHide: true, env: minimalEnvironment(), stdio: ['pipe', 'pipe', 'pipe'] })
  child.stderr.resume() // No raw diagnostic or payload logging.
  child.stdin.on('error', () => {})
  const lines = createInterface({ input: child.stdout })
  let closed = false
  let ready = false
  child.once('exit', () => { if (ready && !closed) options.onUnavailable?.() })
  const close = async () => {
    if (closed) return
    closed = true
    lines.close()
    await new Promise<void>((resolve, reject) => {
      if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return resolve()
      const timer = setTimeout(() => reject(new Error('Local helper cleanup timed out')), 2000)
      child.once('exit', () => { clearTimeout(timer); resolve() })
      child.kill()
    })
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { void close().catch(() => {}); reject(new Error('Local helper unavailable')) }, BROKER_STARTUP_TIMEOUT_MS)
    const failed = () => { clearTimeout(timer); reject(new Error('Local helper unavailable')) }
    child.once('error', failed)
    child.once('exit', failed)
    lines.on('line', line => {
      if (line === 'READY') { ready = true; clearTimeout(timer); resolve(); return }
      void (async () => {
        let reply = { status: 'rejected', durable: false, reason: 'Request denied' } as object
        try {
          if (line.length > Math.ceil(MAX_FRAME / 3) * 4) throw new Error('Limit')
          const decoded = Buffer.from(line, 'base64')
          const request = JSON.parse(decoded.toString('utf8'))
          if (!request || Object.keys(request).sort().join(',') !== 'event,token' || typeof request.token !== 'string' || request.token.length !== token.length) throw new Error('Invalid request')
          if (!timingSafeEqual(Buffer.from(request.token), Buffer.from(token))) throw new Error('Unauthorized')
          if (!options.onControl && request.event && Object.keys(request.event).length === 1 && request.event.type === 'flashback.probe') {
            reply = { status: 'received', durable: false }
          } else reply = options.onControl ? await options.onControl(request.event) : await receiver.receive(request.event)
        } catch { /* Intentionally return a fixed rejection. */ }
        if (!closed) child.stdin.write(Buffer.from(JSON.stringify(reply)).toString('base64') + '\n')
      })()
    })
  })
  return { pipe: `\\\\.\\pipe\\${name}`, token, close, pid: child.pid! }
}

