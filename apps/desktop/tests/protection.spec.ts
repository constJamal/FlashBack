import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtemp, rm, writeFile, readFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'

test('records a local action, isolates the page and protects only a passing replay', async () => {
  test.setTimeout(600000)
  const project = await mkdtemp(join(tmpdir(), 'flashback-protection-project-'))
  const profile = await mkdtemp(join(tmpdir(), 'flashback-protection-profile-'))
  const server = createServer()
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as { port: number }).port
  await new Promise<void>(r => server.close(() => r()))
  const html = '<html><body><input type="password"><button onclick="document.querySelector(\'main\').textContent=oldResult">Log in</button>' +
    '<button onclick="document.querySelector(\'aside\').textContent=feature">New action</button><main></main><aside></aside></body></html>'
  await writeFile(join(project, 'server.cjs'), [
    "const oldResult = 'Welcome'", '// separate changes', "const feature = 'Old feature'",
    `const html = ${JSON.stringify(html)}`,
    `require('node:http').createServer((req,res)=>{res.setHeader('Content-Type','text/html');res.end('<script>const oldResult='+JSON.stringify(oldResult)+';const feature='+JSON.stringify(feature)+'</script>'+html)}).listen(${port},'127.0.0.1')`
  ].join('\n'))
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env
  const app = await electron.launch({ args: ['.'], env: { ...env, FLASHBACK_TEST_ROOT: profile } })
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] })
      dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false })
    }, project)
    await page.getByRole('button', { name: 'Choose project folder' }).click()
    await page.getByTestId('project-path').waitFor()
    await page.getByRole('button', { name: 'Connect', exact: true }).click()
    await expect(page.getByText('Codex · waiting')).toBeVisible({ timeout: 180000 })
    await page.getByRole('button', { name: 'Keep this working' }).click()
    await page.getByLabel('Action name').fill('Login')
    await page.getByLabel('Start command').fill('"' + process.execPath + '" server.cjs')
    await page.getByLabel('Local address').fill('http://127.0.0.1:' + port)
    const popup = app.waitForEvent('window')
    await page.getByRole('button', { name: 'Record action' }).click()
    const protectedPage = await popup
    await protectedPage.locator('input').fill('private-test-input')
    expect(await protectedPage.evaluate(() => [typeof (window as any).flashback, typeof (window as any).require])).toEqual(['undefined', 'undefined'])
    await protectedPage.getByRole('button', { name: 'Log in' }).click()
    await protectedPage.getByText('Welcome').click({ modifiers: ['Alt'] })
    await expect(page.getByRole('button', { name: 'Protect', exact: true })).toBeEnabled()
    await page.getByRole('button', { name: 'Protect', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Login' })).toBeVisible({ timeout: 60000 })
    await expect(page.getByText('Baseline passed', { exact: true })).toBeVisible()
    const files = await readdir(profile, { recursive: true })
    const protectedFile = files.find(f => String(f).endsWith('protection.enc'))
    expect(protectedFile).toBeTruthy()
    expect((await readFile(join(profile, String(protectedFile)))).includes(Buffer.from('private-test-input'))).toBe(false)
    const id = createHash('sha256').update(project.toLowerCase()).digest('hex')
    const forward = (name: string, extra = {}) => new Promise<void>((resolve, reject) => {
      const child = execFile('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-File',
        join(profile, 'profile', 'agent-hook-v2.ps1'), '-Mode', 'Forward', '-Binding',
        join(profile, 'Flashback', 'vault', id, 'agent-binding.dpapi')], { timeout: 120000 },
      error => error ? reject(error) : resolve())
      child.stdin!.end(JSON.stringify({ hook_event_name: name, session_id: 'protect-session', turn_id: 'protect-turn', cwd: project, ...extra }))
    })
    await forward('SessionStart')
    await forward('UserPromptSubmit')
    const action = { tool_name: 'apply_patch', tool_use_id: 'edit', tool_input: {
      command: '*** Begin Patch\n*** Update File: server.cjs\n*** End Patch' } }
    await forward('PreToolUse', action)
    const source = join(project, 'server.cjs')
    await writeFile(source, (await readFile(source, 'utf8')).replace('Welcome', 'Goodbye').replace('Old feature', 'New feature'))
    await forward('PostToolUse', action)
    await forward('Stop')
    await expect(page.getByText('failed · turn')).toBeVisible({ timeout: 90000 })
    await page.getByLabel('Action name').fill('New feature')
    const secondPopup = app.waitForEvent('window')
    await page.getByRole('button', { name: 'Record action' }).click()
    const secondPage = await secondPopup
    await secondPage.getByRole('button', { name: 'New action' }).click()
    await secondPage.getByText('New feature').click({ modifiers: ['Alt'] })
    await expect(page.getByRole('button', { name: 'Protect', exact: true })).toBeEnabled()
    await page.getByRole('button', { name: 'Protect', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'New feature' })).toBeVisible({ timeout: 60000 })
    await page.getByRole('button', { name: 'Fix · Keep Both' }).click()
    await expect(page.getByRole('region', { name: 'Keep Both preview' })).toBeVisible({ timeout: 130000 })
    expect(await readFile(source, 'utf8')).toContain("const oldResult = 'Goodbye'")
    await page.getByRole('button', { name: 'Confirm fix' }).click()
    await expect(page.getByText('Passed your 2 checks. Undo is available in History.')).toBeVisible({ timeout: 90000 })
    expect(await readFile(source, 'utf8')).toContain("const oldResult = 'Welcome'")
    expect(await readFile(source, 'utf8')).toContain("const feature = 'New feature'")
    await page.getByRole('button', { name: 'Preview undo fix' }).click()
    await page.getByRole('button', { name: 'Confirm undo' }).click()
    await expect.poll(() => readFile(source, 'utf8'), { timeout: 30000 }).toContain("const oldResult = 'Goodbye'")
  } finally { await app.close(); await rm(project, { recursive: true, force: true }); await rm(profile, { recursive: true, force: true }) }
})
