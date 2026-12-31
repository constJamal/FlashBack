import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DiagnosticsReport } from '../shared/contracts'
import { minimalEnvironment } from '../../../../packages/cli/src/environment'

const children = new Set<ChildProcess>()
const jobs = new Set<Promise<DiagnosticsReport>>()
let shuttingDown = false

async function execute(workerPath: string): Promise<DiagnosticsReport> {
  const root = await mkdtemp(join(tmpdir(), 'flashback-fixture-'))
  let child: ChildProcess | undefined
  try {
    if (shuttingDown) throw new Error('Application closing')
    return await new Promise((resolve, reject) => {
      const processHandle = spawn(process.execPath, [workerPath, root], { windowsHide: true, env: { ...minimalEnvironment(), ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'ignore'] })
      child = processHandle; children.add(processHandle)
      let data = ''
      let finished = false
      let aborting = false
      const finish = (result?: DiagnosticsReport) => {
        if (finished) return
        finished = true; clearTimeout(timer)
        if (result) resolve(result)
        else reject(new Error('Check unavailable. Verify Windows PowerShell is available and try again.'))
      }
      const abort = () => { if (!aborting) { aborting = true; processHandle.kill() } }
      const timer = setTimeout(abort, 120000)
      processHandle.stdout!.on('data', chunk => { if (!aborting) { data += chunk.toString(); if (data.length > 4096) abort() } })
      processHandle.once('error', () => finish())
      processHandle.once('close', code => {
        if (aborting) { finish(); return }
        try {
          const value = JSON.parse(data)
          if (code !== 0 || value.state !== 'passed' || value.durable !== false || value.files !== 64 || value.events !== 4 || value.changedFiles !== 1) throw new Error('Invalid diagnostic')
          finish(value)
        } catch { finish() }
      })
    })
  } finally {
    if (child) children.delete(child)
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
}

export function runDiagnostics(workerPath: string): Promise<DiagnosticsReport> {
  if (shuttingDown) return Promise.reject(new Error('Application closing'))
  const job = execute(workerPath)
  jobs.add(job)
  void job.finally(() => jobs.delete(job)).catch(() => {})
  return job
}

export async function stopDiagnostics(): Promise<void> {
  shuttingDown = true
  for (const child of children) child.kill()
  await Promise.allSettled([...jobs])
}
