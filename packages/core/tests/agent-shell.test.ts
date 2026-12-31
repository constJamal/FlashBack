import { it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { reconcileCapture } from '../src/capture/reconcile'
import { captureUnknownChanges } from '../src/agent/unknown-changes'
import { readAgentHistory } from '../src/agent/history'

it.skipIf(process.platform !== 'win32')('records shell-created and deleted files as unknown', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fb-shell-')), project = join(root, 'project'), store = join(root, 'store'), key = randomBytes(32)
  try {
    await mkdir(project); await mkdir(store)
    await reconcileCapture(project, store, key)
    const shell = (command: string) => execFileSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
      env: { ...process.env, FB_FIXTURE: project }, stdio: 'ignore', timeout: 10000
    })
    shell("[IO.File]::WriteAllText((Join-Path $env:FB_FIXTURE 'created.txt'), 'fixture')")
    await captureUnknownChanges(project, store, key, null, true)
    shell("Remove-Item -LiteralPath (Join-Path $env:FB_FIXTURE 'created.txt')")
    await captureUnknownChanges(project, store, key, null, true)
    expect((await readAgentHistory(store, key)).unknown?.map(x => x.files)).toEqual([['created.txt'], ['created.txt']])
  } finally { key.fill(0); await rm(root, { recursive: true, force: true }) }
})
