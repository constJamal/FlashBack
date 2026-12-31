import { openHistory } from './navigation'
import { test, expect, _electron as electron } from '@playwright/test'
import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

test('a killed cleanup resumes on restart and leaves retained checkpoint content readable', async () => {
  test.setTimeout(60000)
  const root = await mkdtemp(join(tmpdir(), 'flashback-cleanup-kill-')), project = join(root, 'project'), runtime = join(root, 'runtime')
  await mkdir(project); await mkdir(runtime)
  await writeFile(join(project, 'a.txt'), 'first-a'); await writeFile(join(project, 'b.txt'), 'first-b')
  const env = Object.fromEntries(Object.entries({ ...process.env, FLASHBACK_TEST_ROOT: runtime }).filter((entry): entry is [string, string] => entry[0] !== 'ELECTRON_RUN_AS_NODE' && entry[1] !== undefined))
  const launch = () => electron.launch({ args: ['.'], env })
  let app = await launch()
  let appOpen = true
  try {
    let page = await app.firstWindow()
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }) }, project)
    await page.getByRole('button', { name: 'Choose project folder' }).click()
    await openHistory(page)
    await page.getByRole('button', { name: 'Create checkpoint' }).click(); await expect(page.getByRole('status')).toContainText('Complete')
    const vault = join(runtime, 'Flashback', 'vault'), store = join(vault, (await readdir(vault))[0]), blobs = join(store, 'blobs')
    const originalIds = await readdir(blobs), originalBytes = await Promise.all(originalIds.map(id => readFile(join(blobs, id))))
    await page.getByRole('button', { name: /2 files/ }).click(); await page.getByRole('button', { name: 'Pin checkpoint', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Unpin checkpoint', exact: true })).toBeVisible()
    await writeFile(join(project, 'a.txt'), 'second-a'); await writeFile(join(project, 'b.txt'), 'second-b')
    await page.getByRole('button', { name: 'Create checkpoint' }).click()
    await expect.poll(async () => (await page.evaluate(() => window.flashback.listCheckpoints())).length).toBe(2)
    await page.getByLabel('Retention limit').fill('0'); await page.getByRole('button', { name: 'Save retention' }).click()
    await expect.poll(() => page.evaluate(() => window.flashback.getRetention())).toBe(0)
    expect(await readdir(blobs)).toHaveLength(4)
    await app.close(); appOpen = false
    const marker = join(root, 'cleanup-ready')
    const driver = spawn(resolve('node_modules/node/bin/node.exe'), ['--import', 'tsx', resolve('apps/desktop/tests/cleanup-crash-driver.ts'), project, runtime, marker], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let driverError = ''
    driver.stderr.on('data', chunk => { driverError += String(chunk) })
    let driverExited = false
    driver.once('exit', () => { driverExited = true })
    try {
      try { await expect.poll(async () => { if (driverExited) throw new Error(driverError || 'Cleanup driver exited'); try { return await readFile(marker, 'utf8') } catch { return '' } }, { timeout: 15000 }).toMatch(/^\d+$/) }
      catch (error) { throw new Error(`${error}; driver: ${driverError}`) }
      const exited = new Promise<void>((done, reject) => {
        const timer = setTimeout(() => reject(new Error('desktop did not exit')), 10000)
        driver.stdout.once('data', () => { clearTimeout(timer); done() }); driver.once('error', reject)
      })
      process.kill(Number(await readFile(marker, 'utf8'))); await exited
    } finally { driver.kill() }
    expect(await readdir(store)).toContain('cleanup.enc')
    expect(await readdir(blobs)).toHaveLength(3)
    app = await launch(); appOpen = true; page = await app.firstWindow()
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }) }, project)
    await page.getByRole('button', { name: 'Choose project folder' }).click()
    await openHistory(page)
    await expect(page.getByTestId('project-path')).toHaveText(project)
    const entries = await page.evaluate(() => window.flashback.listCheckpoints())
    expect(entries).toHaveLength(1); expect(entries[0].pinned).toBe(true)
    expect((await readdir(blobs)).sort()).toEqual([...originalIds].sort())
    for (let i = 0; i < originalIds.length; i++) expect(await readFile(join(blobs, originalIds[i]))).toEqual(originalBytes[i])
    const contents = await app.evaluate(async (_electron, args) => {
      const requireModule = process.getBuiltinModule('module').createRequire(args.modulePath)
      const { openWindowsVaultKey } = requireModule(args.modulePath)
      const fs = requireModule('node:fs/promises'), path = requireModule('node:path'), crypto = requireModule('node:crypto')
      const key = await openWindowsVaultKey(args.store)
      try {
        const values = []
        for (const id of args.ids) {
          const bytes = await fs.readFile(path.join(args.store, 'blobs', id)), cipher = crypto.createDecipheriv('aes-256-gcm', key, bytes.subarray(4, 16))
          cipher.setAAD(Buffer.from(id, 'hex')); cipher.setAuthTag(bytes.subarray(-16))
          values.push(Buffer.concat([cipher.update(bytes.subarray(16, -16)), cipher.final()]).toString())
        }
        return values.sort()
      } finally { key.fill(0) }
    }, { modulePath: resolve('out/main/key-service.js'), store, ids: originalIds })
    expect(contents).toEqual(['first-a', 'first-b'])
    expect(await readdir(store)).not.toContain('cleanup.enc')
  } finally { if (appOpen) await app.close(); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) }
})
