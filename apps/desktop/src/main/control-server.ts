import { join } from 'node:path'
import { unlink } from 'node:fs/promises'
import { atomicPrivateFile } from './connection-record'
import { protect } from './agent-connection'
import { startPipeServer } from './pipe-server'

export async function startControlServer(profile: string, broker: string, script: string, handle: (request: unknown) => Promise<object>) {
  const scriptPath = join(profile, 'control-protection.ps1')
  const bindingPath = join(profile, 'control-binding.dpapi')
  await atomicPrivateFile(scriptPath, Buffer.from(script))
  const server = await startPipeServer({ projectId: 'control', root: profile, scriptPath: broker,
    onEvent: async () => false, onControl: handle })
  try {
    const binding = await protect(scriptPath, { pipe: server.pipe, token: server.token })
    await atomicPrivateFile(bindingPath, binding)
  } catch (error) { await server.close(); throw error }
  return async () => {
    try { await unlink(bindingPath).catch(() => {}); await server.close() }
    catch { /* The app may already be shutting down. */ }
  }
}
