import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { scanProbe } from '../../../../packages/core/src/capture-probe'
import { startPipeServer } from './pipe-server'
import type { DiagnosticsReport } from '../shared/contracts'
import { minimalEnvironment } from '../../../../packages/cli/src/environment'

export async function runSyntheticProbe(scriptPath: string, helperPath: string, fixtureRoot?: string): Promise<DiagnosticsReport> {
  const root = fixtureRoot ?? await mkdtemp(join(tmpdir(), 'flashback-fixture-'))
  let server: Awaited<ReturnType<typeof startPipeServer>> | undefined
  try {
    for (let i = 0; i < 64; i++) await writeFile(join(root, `${i}.txt`), Buffer.alloc(1024, 65))
    const first = await scanProbe(root)
    const repeat = await scanProbe(root, first.hashes)
    let events = 0
    server = await startPipeServer({ projectId: 'fixture-project', root, scriptPath, onEvent: async event => {
      if (event.type === 'action.before') {
        const snapshot = await scanProbe(root)
        if (!snapshot.result.stable) throw new Error('Unstable fixture')
      }
      events++
    } })
    const activeServer = server
    async function hook(name: string) {
      const payload = { hook_event_name: name, session_id: 'fixture-session', turn_id: 'fixture-turn', tool_use_id: 'fixture-action', cwd: root, prompt: 'synthetic only' }
      await new Promise<void>((resolve, reject) => {
        const child = spawn(process.execPath, [helperPath], { windowsHide: true, env: { ...minimalEnvironment(), ELECTRON_RUN_AS_NODE: '1', FLASHBACK_PIPE: activeServer.pipe, FLASHBACK_TOKEN: activeServer.token, FLASHBACK_PROJECT_ID: 'fixture-project' }, stdio: ['pipe', 'ignore', 'ignore'] })
        const timer = setTimeout(() => { child.kill(); reject(new Error('Fixture timeout')) }, 5000)
        child.once('error', () => { clearTimeout(timer); reject(new Error('Fixture unavailable')) })
        child.once('exit', code => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error('Fixture rejected')) })
        child.stdin.on('error', () => {})
        child.stdin.end(JSON.stringify(payload))
      })
    }
    await hook('UserPromptSubmit')
    await hook('PreToolUse')
    await writeFile(join(root, '0.txt'), 'synthetic edit')
    await hook('PostToolUse')
    await hook('Stop')
    const after = await scanProbe(root, repeat.hashes)
    if (!first.result.stable || !repeat.result.stable || !after.result.stable || after.result.changedFiles !== 1 || events !== 4) throw new Error('Fixture failed')
    return { state: 'passed', files: first.result.files, bytes: first.result.bytes, firstScanMs: first.result.durationMs, repeatScanMs: repeat.result.durationMs, changedFiles: after.result.changedFiles, events, durable: false }
  } finally {
    try { await server?.close() }
    finally { await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) }
  }
}
