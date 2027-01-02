import { spawn } from 'node:child_process'
import { mkdir, open, readFile, lstat } from 'node:fs/promises'
import { join, basename } from 'node:path'
import { minimalEnvironment, windowsPowerShell } from '../../../../packages/cli/src/environment'
import { processAgentEvent } from '../../../../packages/core/src/agent/process-event'
import { readAgentHistory, writeAgentHistory, interruptOpenTurns } from '../../../../packages/core/src/agent/history'
import { reconcileCapture } from '../../../../packages/core/src/capture/reconcile'
import { watchProject } from '../../../../packages/core/src/capture/watcher'
import { captureUnknownChanges } from '../../../../packages/core/src/agent/unknown-changes'
import { CheckpointIndex } from '../../../../packages/core/src/storage/checkpoint-index'
import { defaultPolicy, exclusionReason, readStoragePolicy, type StoragePolicy } from '../../../../packages/core/src/storage/storage-policy'
import { openWindowsVaultKey, openInstallTransportToken, storageQueue } from './key-service'
import { startPipeServer } from './pipe-server'
import { planCodexHooks, applyCodexHooks, hookExecutable, type HookPlan, type AgentSource } from './hook-config'
import { atomicPrivateFile, canResumeConnection, readConnection, writeConnection } from './connection-record'
import { sendEvent } from '../../../../packages/cli/src/pipe-client'
import { probeFailure } from './test-diagnostics'
import { agentMemoryContext, syncProjectMemory } from '../../../../packages/core/src/memory/project-memory'

type Options = { profile: string; helper: string; broker: string; hookSource: string; source?: AgentSource;
  onTurnEnded?: (target: { project: string; store: string }, turn: string) => void }
import type { AgentView as AgentState } from '../shared/contracts'
const quote = (s: string) => "'" + s.replaceAll("'", "''") + "'"

export async function savedAgentSource(store: string): Promise<AgentSource | null> {
  try { await lstat(join(store, 'connection.enc')) }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e }
  return storageQueue.run(async () => {
    const key = await openWindowsVaultKey(store)
    try { const record = await readConnection(store, key); return record?.connected ? record.source ?? 'codex' : null }
    finally { key.fill(0) }
  })
}

export async function protect(script: string, value: object): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(windowsPowerShell(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', script, '-Mode', 'Protect'], {
      windowsHide: true, env: minimalEnvironment(), stdio: ['pipe', 'pipe', 'ignore']
    })
    let result = ''
    const timer = setTimeout(() => {
      probeFailure('protect-timeout', new Error('Windows protection timeout'))
      child.kill()
    }, 90000)
    child.stdout.on('data', chunk => { result += chunk.toString(); if (result.length > 65536) child.kill() })
    child.stdin.on('error', () => {})
    child.once('error', () => { clearTimeout(timer); reject(new Error('Windows protection unavailable')) })
    child.once('close', code => {
      clearTimeout(timer)
      if (code !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(result)) {
        probeFailure('protect-exit', new Error('Windows protection unavailable'))
        reject(new Error('Windows protection unavailable'))
      }
      else resolve(Buffer.from(result, 'base64'))
    })
    child.stdin.end(JSON.stringify(value))
  })
}

export class AgentConnection {
  private policy: StoragePolicy = defaultPolicy()
  private server?: Awaited<ReturnType<typeof startPipeServer>>
  private monitor?: ReturnType<typeof watchProject>
  private uncertain = false
  private verifiedTurn = false
  private memoryContext?: string
  private current?: { project: string; store: string }
  private state: AgentState['state'] = 'disconnected'
  constructor(private readonly options: Options) {}
  get source(): AgentSource { return this.options.source ?? 'codex' }
  markPaused() { this.state = 'paused' }
  get hasVerifiedTurn() { return this.verifiedTurn && !this.uncertain && this.state !== 'incomplete' }
  async testTransport(project: string, store: string): Promise<boolean> {
    if (!this.server || this.current?.project !== project || this.current.store !== store) return false
    try {
      const plan = await this.plan(project, store)
      if (!plan.before?.equals(plan.after)) return false
      const reply = await sendEvent(this.server.pipe, this.server.token, { type: 'flashback.probe' }, 5000)
      return reply.status === 'received' && !reply.durable
    } catch { return false }
  }
  async policyChanged(project: string, policy: StoragePolicy) {
    if (this.current?.project !== project) return
    this.policy = policy
    try { await this.monitor?.flush(true, true) }
    catch { this.uncertain = true; this.state = 'incomplete' }
  }
  private get script() { return join(this.options.profile, 'agent-hook-v2.ps1') }
  private command(store: string) {
    const code = '& ' + quote(this.script) + ' -Mode Forward -Binding ' + quote(join(store, 'agent-binding.dpapi'))
    // Claude Code may execute hook commands through a POSIX shell on Windows.
    const executable = hookExecutable(this.source, windowsPowerShell())
    return (executable.includes(' ') ? '"' + executable + '"' : executable) + ' -NoLogo -NoProfile -NonInteractive -EncodedCommand ' + Buffer.from(code, 'utf16le').toString('base64')
  }
  async plan(project: string, store: string, disconnect = false): Promise<HookPlan> {
    let previous: string | undefined
    try {
      await lstat(join(store, 'connection.enc'))
      previous = await storageQueue.run(async () => {
        const key = await openWindowsVaultKey(store)
        try { const record = await readConnection(store, key); return record?.connected ? record.command : undefined }
        finally { key.fill(0) }
      })
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    return planCodexHooks(project, this.command(store), disconnect, this.source, previous)
  }
  private async prepareScript() {
    await mkdir(this.options.profile, { recursive: true })
    try {
      const info = await lstat(this.script)
      if (!info.isFile() || info.isSymbolicLink() || !(await readFile(this.script)).equals(Buffer.from(this.options.hookSource))) throw new Error('Unexpected hook script')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
      const file = await open(this.script, 'wx', 0o600)
      try { await file.writeFile(this.options.hookSource); await file.sync() } finally { await file.close() }
    }
  }
  private async start(project: string, store: string) {
    try { await this.prepareScript() } catch (error) { probeFailure('hook-script', error); throw error }
    const token = await openInstallTransportToken(this.options.profile).catch(error => { probeFailure('transport-key', error); throw error })
    await storageQueue.run(async () => {
      const key = await openWindowsVaultKey(store)
      try {
        this.policy = await readStoragePolicy(store, key)
        const history = await readAgentHistory(store, key)
        interruptOpenTurns(history)
        await writeAgentHistory(store, key, history)
        const entries = await (await CheckpointIndex.open(join(store, 'index'), key)).list()
        if (entries.length) await captureUnknownChanges(project, store, key, null, true)
        else await reconcileCapture(project, store, key)
      } finally { key.fill(0) }
    }).catch(error => { probeFailure('initial-reconcile', error); throw error })
    const server = await startPipeServer({ projectId: basename(store), root: project, scriptPath: this.options.broker, token, source: this.source,
      getMemoryContext: () => this.memoryContext,
      onUnavailable: () => {
        this.uncertain = true; this.state = 'incomplete'
        void storageQueue.run(async () => {
          const key = await openWindowsVaultKey(store)
          try { const history = await readAgentHistory(store, key); interruptOpenTurns(history); await writeAgentHistory(store, key, history) }
          finally { key.fill(0) }
        }).catch(() => {})
      },
      onEvent: async event => {
        const deadline = Date.now() + 18000
        let captureDeadline = this.uncertain ? 0 : deadline
        try {
          if (event.type === 'turn.ended') await this.monitor?.flush(true)
          else if (event.type === 'prompt.started' || event.type === 'action.before') await this.monitor?.flush()
        } catch { captureDeadline = 0; this.uncertain = true; this.state = 'incomplete' }
        const durable = await storageQueue.run(async () => {
          const key = await openWindowsVaultKey(store)
          try {
            const durable = await processAgentEvent(project, store, key, event, captureDeadline)
            if (durable && (event.type === 'prompt.started' || event.type === 'turn.ended')) {
              try { this.memoryContext = agentMemoryContext(await syncProjectMemory(store, key)) }
              catch { this.memoryContext = undefined }
            }
            if (durable && event.type === 'turn.ended') {
              const history = await readAgentHistory(store, key)
              this.verifiedTurn = history.sessions.some(s => s.id === event.sessionId &&
                s.turns.some(t => t.id === event.turnId && t.status === 'complete'))
            }
            if (durable && event.type === 'prompt.started' && this.state === 'waiting') this.state = 'active'
            if (!durable) this.state = 'incomplete'
            return durable
          } catch { this.uncertain = true; this.state = 'incomplete'; return false } finally { key.fill(0) }
        })
        if (event.type === 'turn.ended' && event.turnId) this.options.onTurnEnded?.({ project, store }, event.turnId)
        return durable
      } }).catch(error => { probeFailure('agent-pipe', error); throw error })
    try {
      const binding = await protect(this.script, { pipe: server.pipe, token, projectId: basename(store), root: project,
        nodeExe: process.execPath, helper: this.options.helper, source: this.source })
      await atomicPrivateFile(join(store, 'agent-binding.dpapi'), binding)
      this.server = server; this.current = { project, store }; this.state = 'paused'; this.uncertain = false; this.verifiedTurn = false
      this.monitor = watchProject(project, (paths, force) => storageQueue.run(async () => {
        const key = await openWindowsVaultKey(store)
        try { return await captureUnknownChanges(project, store, key, paths, force) }
        catch { this.uncertain = true; this.state = 'incomplete'; throw new Error('Project reconciliation failed') }
        finally { key.fill(0) }
      }), { isExcluded: path => Boolean(exclusionReason(path, this.policy)) })
    } catch (e) { await server.close(); throw e }
  }
  async connect(project: string, store: string, plan: HookPlan) {
    await this.stop()
    try { await this.start(project, store) } catch (error) { probeFailure('agent-start', error); throw error }
    try {
      await storageQueue.run(async () => {
        const key = await openWindowsVaultKey(store)
        try {
          const old = await readConnection(store, key)
          if (old?.connected && (old.source ?? 'codex') !== this.source) throw new Error('Disconnect the current agent first')
          await writeConnection(store, key, { version: 1, command: plan.command, original: old?.connected ? old.original : plan.before?.toString('base64') ?? null, connected: true, source: this.source, executable: process.execPath })
        } finally { key.fill(0) }
      })
      await applyCodexHooks(project, plan)
      this.state = 'waiting'
    } catch (e) { probeFailure('agent-connect', e); await this.stop(); throw e }
  }
  async resume(project: string, store: string): Promise<boolean> {
    await this.stop()
    try { await lstat(join(store, 'connection.enc')) } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw e
    }
    let record
    try { record = await storageQueue.run(async () => {
      const key = await openWindowsVaultKey(store)
      try { return await readConnection(store, key) } finally { key.fill(0) }
    }) } catch { return false }
    if (!canResumeConnection(record, this.source, this.command(store), process.execPath)) return false
    const plan = await this.plan(project, store)
    // Require the installed entries to be unchanged before resuming.
    if (!plan.before || !plan.before.equals(plan.after)) return false
    await this.start(project, store)
    this.state = 'waiting'
    return true
  }
  async disconnect(project: string, store: string, plan: HookPlan) {
    await applyCodexHooks(project, plan)
    await this.stop()
    await storageQueue.run(async () => {
      const key = await openWindowsVaultKey(store)
      try {
        const record = await readConnection(store, key)
        if (record) await writeConnection(store, key, { ...record, connected: false })
      } finally { key.fill(0) }
    })
    this.state = 'disconnected'
  }
  async stop() {
    if (this.monitor) { const monitor = this.monitor; this.monitor = undefined; await monitor.close() }
    if (this.server) { const server = this.server; this.server = undefined; await server.close() }
    const current = this.current
    this.current = undefined
    this.verifiedTurn = false
    this.memoryContext = undefined
    if (current) await storageQueue.run(async () => {
      const key = await openWindowsVaultKey(current.store)
      try { const history = await readAgentHistory(current.store, key); interruptOpenTurns(history); await writeAgentHistory(current.store, key, history) }
      finally { key.fill(0) }
    })
    this.state = current ? 'paused' : 'disconnected'
  }
  async view(store: string): Promise<AgentState> {
    let sessions: AgentState['sessions'] = []
    let unknown: AgentState['unknown'] = []
    try {
      await lstat(join(store, 'agent-history.enc'))
      const data = await storageQueue.run(async () => {
        const key = await openWindowsVaultKey(store)
        try {
          const history = await readAgentHistory(store, key)
          const entries = await (await CheckpointIndex.open(join(store, 'index'), key)).list()
          const byId = new Map(entries.map(e => [e.id, e]))
          const count = (before: string | null, after: string | null) => {
            const a = before ? byId.get(before) : undefined, b = after ? byId.get(after) : undefined
            if (!a || !b) return null
            return [...new Set([...Object.keys(a.files), ...Object.keys(b.files)])].filter(p => a.files[p] !== b.files[p]).length
          }
          return {
            sessions: history.sessions.map(s => ({ id: s.id, startedAt: s.startedAt, endedAt: s.endedAt, turns: s.turns.map(t => ({
              id: t.id, startedAt: t.startedAt, ...(t.prompt !== undefined ? { prompt: t.prompt } : {}), status: t.status, before: t.before, after: t.after, reasons: t.reasons,
              changedFiles: count(t.before, t.after), actions: t.actions.map(a => ({ id: a.id, tool: a.tool, before: a.before, after: a.after }))
            })) })),
            unknown: (history.unknown ?? []).map(u => ({ checkpoint: u.checkpoint, at: u.at, files: u.files.length }))
          }
        } finally { key.fill(0) }
      })
      sessions = data.sessions; unknown = data.unknown
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.state = 'incomplete'
    }
    return { state: this.state, source: this.source, sessions, unknown }
  }
}
