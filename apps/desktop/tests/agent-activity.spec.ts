import { openAdvanced, openHistory } from './navigation'
import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execute = promisify(execFile)
for (const mode of ['patch', 'shell'] as const) test(`connects a disposable project, saves ${mode} through the real pipe, reopens and rewinds`, async () => {
  test.setTimeout(600000)
  const root = await realpath(await mkdtemp(join(tmpdir(), 'fb-desktop-agent-'))), project = join(root, 'project'), runtime = join(root, 'runtime')
  await mkdir(project); await mkdir(runtime); await writeFile(join(project, 'a.txt'), 'before')
  const env = Object.fromEntries(Object.entries({ ...process.env, FLASHBACK_TEST_ROOT: runtime }).filter((e): e is [string, string] => e[0] !== 'ELECTRON_RUN_AS_NODE' && e[1] !== undefined))
  let app = await electron.launch({ args: ['.'], env })
  const select = async () => {
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
      dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false })
    }, project)
    const page = await app.firstWindow()
    await page.getByRole('button', { name: 'Choose project folder' }).click()
    await openHistory(page)
    await expect(page.getByText('Codex · waiting')).toBeVisible({ timeout: 180000 })
    return page
  }
  try {
    let page = await app.firstWindow()
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
      dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false })
    }, project)
    await page.getByRole('button', { name: 'Choose project folder' }).click()
    await openHistory(page)
    await page.getByRole('button', { name: 'Connect', exact: true }).click()
    await expect(page.getByText('Codex · waiting')).toBeVisible({ timeout: 180000 })
    const config = JSON.parse(await readFile(join(project, '.codex', 'hooks.json'), 'utf8'))
    expect(config.hooks.PreToolUse.length).toBe(1)
    const id = createHash('sha256').update(project.toLowerCase()).digest('hex')
    const script = join(runtime, 'profile', 'agent-hook-v2.ps1'), binding = join(runtime, 'Flashback', 'vault', id, 'agent-binding.dpapi')
    const forward = async (payload: string) => new Promise<string>((resolve, reject) => {
        const child = execFile('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', script, '-Mode', 'Forward', '-Binding', binding], { timeout: 120000 }, (error, stdout) => error ? reject(error) : resolve(stdout))
        child.stdin!.end(payload)
    })
    const send = async (name: string, extra = {}) => {
      const result = await forward(JSON.stringify({ hook_event_name: name, session_id: 'session', turn_id: 'turn', cwd: project, ...extra }))
      const output = result.trim() ? JSON.parse(result) : {}
      expect(output.systemMessage).toBeUndefined()
      return result
    }
    await send('SessionStart')
    const memoryReply = JSON.parse(await send('UserPromptSubmit', { prompt: 'Change the sample' }))
    expect(memoryReply.hookSpecificOutput).toMatchObject({ hookEventName: 'UserPromptSubmit',
      additionalContext: expect.stringContaining('Flashback project memory') })
    await expect(page.getByText('Codex · active')).toBeVisible({ timeout: 20000 })
    if (mode === 'shell') {
      const read = { tool_name: 'Bash', tool_use_id: 'read', tool_input: { command: 'Get-Content -LiteralPath a.txt' } }
      await send('PreToolUse', read)
      expect((await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', read.tool_input.command], { cwd: project })).stdout.trim()).toBe('before')
      await send('PostToolUse', read)
    }
    const action = mode === 'patch'
      ? { tool_name: 'apply_patch', tool_use_id: 'action', tool_input: { command: '*** Begin Patch\n*** Update File: a.txt\n*** End Patch' } }
      : { tool_name: 'Bash', tool_use_id: 'action', tool_input: { command: "Set-Content -LiteralPath a.txt -Value 'after' -NoNewline" } }
    await send('PreToolUse', action)
    if (mode === 'shell') await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', action.tool_input.command], { cwd: project })
    else await writeFile(join(project, 'a.txt'), 'after')
    await send('PostToolUse', action)
    await send('Stop'); await send('SessionEnd')
    await page.getByRole('button', { name: 'Home', exact: true }).click()
    await expect(page.getByText('Change the sample', { exact: true })).toBeVisible({ timeout: 20000 })
    await expect(page.getByRole('button', { name: 'Undo this' })).toBeEnabled()
    await page.getByRole('button', { name: 'Undo this' }).click()
    await expect(page.getByRole('heading', { name: 'Review undo' })).toBeVisible()
    await page.getByRole('button', { name: 'Cancel preview' }).click()
    await openHistory(page)
    await page.getByRole('button', { name: 'Pause', exact: true }).click()
    await expect(page.getByText('Codex · paused')).toBeVisible()
    await page.getByRole('button', { name: 'Resume', exact: true }).click()
    await expect(page.getByText('Codex · waiting')).toBeVisible({ timeout: 180000 })
    await app.close()
    expect(JSON.parse(await forward(JSON.stringify({ hook_event_name: 'SessionStart', session_id: 'offline', cwd: project }))).systemMessage).toContain('unavailable')
    app = await electron.launch({ args: ['.'], env })
    page = await select()
    const history = await page.evaluate(() => window.flashback.agentState())
    const session = history.sessions[0], turn = session.turns[0]
    await page.getByLabel('History source').selectOption('codex')
    await page.getByLabel('History session').selectOption(session.id)
    await page.getByLabel('History turn').selectOption(turn.id)
    await expect(page.getByText(/actions · complete/)).toBeVisible()
    await page.getByRole('button', { name: 'Before turn' }).click()
    await page.getByRole('button', { name: 'After turn' }).click()
    await page.getByRole('button', { name: 'Preview turn rewind' }).click()
    await expect(page.getByRole('heading', { name: 'Restore preview' })).toBeVisible()
    await page.getByRole('button', { name: 'Cancel preview' }).click()
    await openAdvanced(page)
    await page.getByRole('button', { name: 'Agent activity' }).click()
    await expect(page.getByText(/complete · 1 changed files/)).toBeVisible({ timeout: 20000 })
    if (mode === 'patch') {
      await page.getByRole('button', { name: 'Preview selective rewind' }).click()
      await expect(page.getByRole('region', { name: 'Selective rewind preview' })).toBeVisible({ timeout: 30000 })
      await expect(page.getByText(/clean text merge can still break dependencies/i)).toBeVisible()
      await page.getByRole('button', { name: 'Confirm selective rewind' }).click()
      await expect(page.getByText('Operation completed.')).toBeVisible({ timeout: 30000 })
      expect(await readFile(join(project, 'a.txt'), 'utf8')).toBe('before')
      await app.close()
      app = await electron.launch({ args: ['.'], env })
      await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false }) })
      page = await app.firstWindow()
      await page.getByLabel('Saved projects').selectOption({ label: 'project' })
      await openHistory(page)
      await page.getByTestId('project-path').waitFor()
      const undo = await page.evaluate(() => window.flashback.previewUndo())
      expect((await page.evaluate(token => window.flashback.confirmRestore(token), undo.token)).state).toBe('completed')
      expect(await readFile(join(project, 'a.txt'), 'utf8')).toBe('after')
      await openAdvanced(page)
      await page.getByRole('button', { name: 'Agent activity' }).click()
    }
    await page.getByRole('button', { name: 'Preview turn rewind' }).click()
    await expect(page.getByRole('heading', { name: 'Restore preview' })).toBeVisible({ timeout: 30000 })
    await page.getByRole('button', { name: 'Confirm restore' }).click()
    await expect(page.getByText('Operation completed.')).toBeVisible({ timeout: 30000 })
    expect(await readFile(join(project, 'a.txt'), 'utf8')).toBe('before')
    await page.getByRole('button', { name: 'Disconnect', exact: true }).click()
    await expect(page.getByText('Codex · disconnected')).toBeVisible({ timeout: 20000 })
    expect(JSON.parse(await readFile(join(project, '.codex', 'hooks.json'), 'utf8')).hooks.PreToolUse).toBeUndefined()
  } finally { await app.close().catch(() => {}); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) }
})
