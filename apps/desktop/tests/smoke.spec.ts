import { openAdvanced, openHistory } from './navigation'
import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawn } from 'node:child_process'

test('desktop shell selects a folder safely and keeps protection inactive', async () => {
  // HTML entities are legal Windows filename characters; they must remain literal text.
  const project = await mkdtemp(join(tmpdir(), 'flashback-&lt;img onerror=alert(1)&gt;-'))
  const profile = await mkdtemp(join(tmpdir(), 'flashback-profile-'))
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env
  const cleanEnv = Object.fromEntries(Object.entries({ ...env, FLASHBACK_TEST_ROOT: profile }).filter((entry): entry is [string, string] => entry[1] !== undefined))
  const app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], env: cleanEnv })
  try {
    const page = await app.firstWindow()
    await page.getByRole('button', { name: 'About', exact: true }).click()
    await expect(page.getByRole('region', { name: 'About Flashback' })).toContainText('Version')
    const build = await page.evaluate(() => window.flashback.buildInfo())
    expect(build.commit).toMatch(/^(?:[a-f0-9]{40}|development)$/)
    await page.getByRole('button', { name: 'About', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Open a project' })).toBeVisible()
    await expect(page.getByRole('region', { name: 'First-run guide' }).locator('li')).toHaveCount(3)
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await expect(page.getByText('Protection inactive', { exact: true })).toBeVisible()
    await openHistory(page)
    await expect(page.getByRole('button', { name: 'Restore', exact: true })).toBeDisabled()
    await page.getByRole('button', { name: 'Home', exact: true }).click()
    expect(await page.evaluate(() => typeof (window as any).require)).toBe('undefined')
    expect(await page.evaluate(() => Object.keys(window.flashback).sort())).toEqual(['agentControl', 'agentState', 'buildInfo', 'checkUpdates', 'chooseProject', 'cleanupPreview', 'confirmCleanup', 'confirmRestore', 'confirmSelective', 'createCheckpoint', 'editProjectMemory', 'exportProjectMemory', 'getRetention', 'getStatus', 'getStoragePolicy', 'historicalTree', 'historyDiff', 'keepCancel', 'keepConfirm', 'keepSearch', 'listCheckpoints', 'onRestoreProgress', 'openRelease', 'openSavedProject', 'pinCheckpoint', 'previewRestore', 'previewSelective', 'previewUndo', 'projectMemory', 'protectionCancel', 'protectionRemove', 'protectionSave', 'protectionStart', 'protectionState', 'recoverRestore', 'renameBranch', 'restoreState', 'runDiagnostics', 'savedProjects', 'setReleaseRepository', 'setRetention', 'setStoragePolicy', 'shareProjectMemory', 'storageEstimate', 'storageUsage', 'testConnection', 'timeline'])
    const security = await app.evaluate(({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents as unknown as { getLastWebPreferences(): { sandbox: boolean; contextIsolation: boolean; nodeIntegration: boolean } }
      const prefs = contents.getLastWebPreferences()
      return { sandbox: prefs.sandbox, contextIsolation: prefs.contextIsolation, nodeIntegration: prefs.nodeIntegration }
    })
    expect(security).toEqual({ sandbox: true, contextIsolation: true, nodeIntegration: false })
    const keyProtection = await app.evaluate(async ({ safeStorage }) => {
      if (!await safeStorage.isAsyncEncryptionAvailable()) return { available: false }
      const marker = 'generated-test-key-marker'
      const protectedBytes = await safeStorage.encryptStringAsync(marker)
      const decoded = await safeStorage.decryptStringAsync(protectedBytes)
      let corruptRejected = false
      try { await safeStorage.decryptStringAsync(Buffer.alloc(protectedBytes.length, 0)) } catch { corruptRejected = true }
      return { available: true, roundTrip: decoded.result === marker, plaintextAbsent: !protectedBytes.includes(Buffer.from(marker)), corruptRejected }
    })
    expect(keyProtection).toEqual({ available: true, roundTrip: true, plaintextAbsent: true, corruptRejected: true })
    const serviceCheck = await app.evaluate(async (_electron, args) => {
      const requireModule = process.getBuiltinModule('module').createRequire(args.modulePath)
      const { openWindowsVaultKey } = requireModule(args.modulePath)
      const fs = requireModule('node:fs/promises')
      const path = requireModule('node:path')
      const vault = path.join(args.profile, 'qa-vault')
      const first = await openWindowsVaultKey(vault)
      const second = await openWindowsVaultKey(vault)
      const disk = await fs.readFile(path.join(vault, 'key.protected'))
      await fs.writeFile(path.join(vault, 'key.protected'), Buffer.from('corrupt'))
      let corruptRejected = false
      try { await openWindowsVaultKey(vault) } catch { corruptRejected = true }
      await fs.unlink(path.join(vault, 'key.protected'))
      await fs.writeFile(path.join(vault, 'existing-index'), 'fixture')
      let lostRejected = false
      try { await openWindowsVaultKey(vault) } catch { lostRejected = true }
      return { same: first.equals(second), protected: !disk.includes(Buffer.from(first.toString('base64'))), corruptRejected, lostRejected }
    }, { modulePath: resolve('out/main/key-service.js'), profile })
    expect(serviceCheck).toEqual({ same: true, protected: true, corruptRejected: true, lostRejected: true })
    const checkpointCheck = await app.evaluate(async (_electron, args) => {
      const requireModule = process.getBuiltinModule('module').createRequire(args.modulePath)
      const { createWindowsCheckpoint } = requireModule(args.modulePath)
      const fs = requireModule('node:fs/promises')
      const path = requireModule('node:path')
      const source = path.join(args.profile, 'checkpoint-source')
      const store = path.join(args.profile, 'checkpoint-store')
      await fs.mkdir(source)
      await fs.writeFile(path.join(source, 'file.txt'), 'sample private marker')
      const result = await createWindowsCheckpoint(source, store)
      const temporary = path.join(store, 'blobs', `.pending-${'a'.repeat(32)}`)
      await fs.writeFile(temporary, 'unfinished encrypted fixture')
      const quick = await Promise.all([createWindowsCheckpoint(source, store), createWindowsCheckpoint(source, store)])
      let recovered = false
      try { await fs.stat(temporary) } catch (error) { recovered = (error as NodeJS.ErrnoException).code === 'ENOENT' }
      return { status: result.status, keyExists: Boolean(await fs.stat(path.join(store, 'key.protected'))), quick: quick.map((item: { status: string }) => item.status), recovered }
    }, { modulePath: resolve('out/main/key-service.js'), profile })
    expect(checkpointCheck).toEqual({ status: 'complete', keyExists: true, quick: ['complete', 'complete'], recovered: true })
    await app.evaluate(({ dialog }) => { dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] }) })
    await page.getByRole('button', { name: 'Choose project folder' }).click()
    await openHistory(page)
    await expect(page.getByRole('heading', { name: 'Open a project' })).toBeVisible()
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }) }, project)
    await page.getByRole('button', { name: 'Choose project folder' }).click()
    await openHistory(page)
    await expect(page.getByTestId('project-path')).toHaveText(project)
    expect(await page.locator('img').count()).toBe(0)
    expect(await page.getByTestId('project-path').innerHTML()).toContain('&amp;lt;img')
    await expect(page.getByText('Protection inactive', { exact: true })).toBeVisible()
    expect(await readdir(project)).toEqual([])
    await page.getByRole('button', { name: 'Switch to dark theme' }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await page.screenshot({ path: 'test-results/batch-1-dark.png' })
    await page.getByRole('button', { name: 'Switch to light theme' }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await openAdvanced(page)
    await page.getByRole('button', { name: 'Diagnostics', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Connection check' })).toBeVisible()
    await page.getByRole('button', { name: 'Run check', exact: true }).click()
    await expect(page.getByText('Check passed', { exact: true })).toBeVisible({ timeout: 150000 })
    await expect(page.getByText('Received in memory', { exact: true })).toBeVisible()
    await page.screenshot({ path: 'test-results/batch-1-diagnostics.png' })
    await page.getByRole('button', { name: 'History', exact: true }).click()
    await expect(page.getByTestId('project-path')).toHaveText(project)
    const currentUrl = page.url()
    await page.evaluate(() => { window.open('https://example.com') })
    expect(app.windows()).toHaveLength(1)
    await page.evaluate(() => { window.location.href = 'https://example.com' })
    await page.waitForTimeout(200)
    expect(page.url()).toBe(currentUrl)
    const csp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content')
    expect(csp).toContain("connect-src 'none'")
    expect(csp).toContain("script-src 'self'")
    expect(await page.evaluate(() => {
      (window as any).__unsafe = false
      const script = document.createElement('script')
      script.textContent = 'window.__unsafe = true'
      document.body.append(script)
      return (window as any).__unsafe
    })).toBe(false)
    await page.setViewportSize({ width: 960, height: 640 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await page.screenshot({ path: 'test-results/batch-1-compact.png' })
    await page.setViewportSize({ width: 1280, height: 840 })
    await page.screenshot({ path: 'test-results/batch-1-desktop.png' })
  } finally {
    await app.close()
    await rm(project, { recursive: true, force: true })
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})

test('closing the app during a check terminates owned diagnostic work', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'flashback-shutdown-'))
  const env = Object.fromEntries(Object.entries({ ...process.env, FLASHBACK_TEST_ROOT: profile }).filter((entry): entry is [string, string] => entry[0] !== 'ELECTRON_RUN_AS_NODE' && entry[1] !== undefined))
  let app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], env })
  const child = app.process()
  try {
    const page = await app.firstWindow()
    await openHistory(page)
    await openAdvanced(page)
    await page.getByRole('button', { name: 'Diagnostics', exact: true }).click()
    await page.getByRole('button', { name: 'Run check', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Checking…' })).toBeVisible()
    await app.close()
  } finally {
    if (child.exitCode === null && child.signalCode === null) await app.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})

test('a second desktop launch using the same profile exits while the first stays open', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'flashback-single-instance-'))
  const env = Object.fromEntries(Object.entries({ ...process.env, FLASHBACK_TEST_ROOT: profile }).filter((entry): entry is [string, string] => entry[0] !== 'ELECTRON_RUN_AS_NODE' && entry[1] !== undefined))
  const app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], env })
  try {
    const page = await app.firstWindow()
    expect(await app.evaluate(({ app }) => app.getPath('userData'))).toBe(join(profile, 'profile'))
    const blobs = join(profile, 'Flashback', 'vault', 'a'.repeat(64), 'blobs')
    await mkdir(blobs, { recursive: true })
    const sentinel = `.pending-${'b'.repeat(32)}`
    await writeFile(join(blobs, sentinel), 'unfinished fixture')
    const child = spawn(app.process().spawnfile, ['.', `--user-data-dir=${join(profile, 'alternate')}`], { env, windowsHide: true, stdio: 'ignore' })
    const exit = await new Promise<number | null>((resolveExit, reject) => {
      const timer = setTimeout(() => { child.kill(); reject(new Error('second instance did not exit')) }, 15000)
      child.once('error', reject)
      child.once('exit', code => { clearTimeout(timer); resolveExit(code) })
    })
    expect(exit).toBe(0)
    expect(await readFile(join(blobs, sentinel), 'utf8')).toBe('unfinished fixture')
    await expect(page.getByRole('heading', { name: 'Open a project' })).toBeVisible()
  } finally {
    await app.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})

test('creates an encrypted checkpoint from the interface in a temporary vault', async () => {
  const project = await mkdtemp(join(tmpdir(), 'flashback-ui-project-'))
  const profile = await mkdtemp(join(tmpdir(), 'flashback-ui-profile-'))
  const local = await mkdtemp(join(tmpdir(), 'flashback-ui-local-'))
  const env = Object.fromEntries(Object.entries({ ...process.env, FLASHBACK_TEST_ROOT: local }).filter((entry): entry is [string, string] => entry[0] !== 'ELECTRON_RUN_AS_NODE' && entry[1] !== undefined))
  await writeFile(join(project, 'sample.txt'), 'PRIVATE_CHECKPOINT_TEST_MARKER')
  let app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], env })
  try {
    let page = await app.firstWindow()
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }) }, project)
    await page.getByRole('button', { name: 'Choose project folder' }).click()
    await openHistory(page)
    await page.getByRole('button', { name: 'Create checkpoint' }).click()
    await expect(page.getByRole('status')).toContainText('Complete', { timeout: 30000 })
    const measured = await page.evaluate(() => window.flashback.storageUsage())
    expect(measured.project).toBeGreaterThan(0)
    expect(measured.total).toBe(measured.project)
    const vault = join(local, 'Flashback', 'vault')
    const projects = await readdir(vault)
    expect(projects).toHaveLength(1)
    const blobs = join(vault, projects[0], 'blobs')
    for (const file of await readdir(blobs)) expect((await readFile(join(blobs, file))).includes(Buffer.from('PRIVATE_CHECKPOINT_TEST_MARKER'))).toBe(false)
    const indexPath = join(vault, projects[0], 'index', 'index.enc')
    expect((await readFile(indexPath)).includes(Buffer.from('PRIVATE_CHECKPOINT_TEST_MARKER'))).toBe(false)
    expect((await readFile(join(vault, projects[0], 'key.protected'))).includes(Buffer.from('PRIVATE_CHECKPOINT_TEST_MARKER'))).toBe(false)
    await page.getByRole('button', { name: /1 files/ }).click()
    await page.getByRole('button', { name: 'Pin checkpoint', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Unpin checkpoint', exact: true })).toBeVisible()
    await expect(page.getByLabel('Retention limit')).toHaveValue('20')
    await page.getByLabel('Retention limit').fill('0')
    await page.getByRole('button', { name: 'Save retention' }).click()
    await expect.poll(() => page.evaluate(() => window.flashback.getRetention())).toBe(0)
    await page.getByRole('button', { name: 'Preview cleanup' }).click()
    await expect(page.getByText('Cleanup preview: 0 checkpoints')).toBeVisible()
    const interrupted = `.pending-${'c'.repeat(32)}`
    await writeFile(join(blobs, interrupted), 'unfinished encrypted fixture')
    await app.close()
    app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], env })
    page = await app.firstWindow()
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }) }, project)
    await page.getByRole('button', { name: 'Choose project folder' }).click()
    await openHistory(page)
    await page.getByRole('button', { name: /1 files/ }).click()
    await expect(page.getByLabel('Retention limit')).toHaveValue('0')
    expect(await readdir(blobs)).not.toContain(interrupted)
    await expect(page.getByRole('button', { name: /sample\.txt added/ })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Unpin checkpoint', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Unpin checkpoint', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Pin checkpoint', exact: true })).toBeVisible()
    const prior = await readFile(indexPath)
    await page.getByRole('button', { name: 'Preview cleanup' }).click()
    await expect(page.getByText('Cleanup preview: 1 checkpoints')).toBeVisible()
    expect(await readFile(indexPath)).toEqual(prior)
    await rm(join(vault, projects[0], 'key.protected'))
    await page.getByRole('button', { name: 'Create checkpoint' }).click()
    await expect(page.getByRole('alert')).toContainText('Could not save the checkpoint', { timeout: 30000 })
    expect(await readFile(indexPath)).toEqual(prior)
  } finally {
    await app.close()
    await Promise.all([project, profile, local].map(path => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })))
  }
})


