import { openHistory } from './navigation'
import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

test('confirmation deletes only the previewed checkpoint and protects pinned data', async () => {
  test.setTimeout(60000)
  const root = await mkdtemp(join(tmpdir(), 'flashback-cleanup-desktop-')), project = join(root, 'project'), runtime = join(root, 'runtime')
  await mkdir(project); await mkdir(runtime)
  await writeFile(join(project, 'shared.txt'), 'shared fixture'); await writeFile(join(project, 'changed.txt'), 'original fixture')
  const env = Object.fromEntries(Object.entries({ ...process.env, FLASHBACK_TEST_ROOT: runtime }).filter((entry): entry is [string, string] => entry[0] !== 'ELECTRON_RUN_AS_NODE' && entry[1] !== undefined))
  const app = await electron.launch({ args: ['.'], env })
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }) }, project)
    await page.getByRole('button', { name: 'Choose project folder' }).click()
    await openHistory(page)
    await page.getByRole('button', { name: 'Create checkpoint' }).click()
    await expect(page.getByRole('status')).toContainText('Complete')
    await page.getByRole('button', { name: /2 files/ }).click()
    await page.getByRole('button', { name: 'Pin checkpoint', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Unpin checkpoint', exact: true })).toBeVisible()
    await writeFile(join(project, 'changed.txt'), 'later fixture')
    await page.getByRole('button', { name: 'Create checkpoint' }).click()
    await expect.poll(async () => (await page.evaluate(() => window.flashback.listCheckpoints())).length).toBe(2)
    await page.getByLabel('Retention limit').fill('0'); await page.getByRole('button', { name: 'Save retention' }).click()
    await expect.poll(() => page.evaluate(() => window.flashback.getRetention())).toBe(0)
    await page.getByRole('button', { name: 'Preview cleanup' }).click()
    await expect(page.getByText('Cleanup preview: 1 checkpoints')).toBeVisible()
    const vault = join(runtime, 'Flashback', 'vault'), store = join(vault, (await readdir(vault))[0])
    const index = join(store, 'index', 'index.enc'), before = await readFile(index)
    const blobNames = await readdir(join(store, 'blobs'))
    await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false }) })
    await page.getByRole('button', { name: 'Delete previewed checkpoints' }).click()
    expect(await readFile(index)).toEqual(before)
    expect(await readdir(join(store, 'blobs'))).toEqual(blobNames)
    const stale = await page.evaluate(() => window.flashback.cleanupPreview())
    await page.getByRole('button', { name: /2 files/ }).first().click()
    await page.getByRole('button', { name: 'Pin checkpoint', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Unpin checkpoint', exact: true })).toBeVisible()
    await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false }) })
    expect(await page.evaluate(async token => { try { await window.flashback.confirmCleanup(token); return false } catch { return true } }, stale.token)).toBe(true)
    expect(await readdir(join(store, 'blobs'))).toEqual(blobNames)
    await page.getByRole('button', { name: 'Unpin checkpoint', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Pin checkpoint', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Preview cleanup' }).click()
    await expect(page.getByText('Cleanup preview: 1 checkpoints')).toBeVisible()
    await page.getByRole('button', { name: 'Delete previewed checkpoints' }).click()
    await expect(page.getByText('Deleted 1 checkpoints.')).toBeVisible()
    const remaining = await page.evaluate(() => window.flashback.listCheckpoints())
    expect(remaining).toHaveLength(1); expect(remaining[0].pinned).toBe(true)
    const after = await readdir(join(store, 'blobs'))
    expect(after).toHaveLength(blobNames.length - 1)
    const decrypts = await app.evaluate(async (_electron, args) => {
      const requireModule = process.getBuiltinModule('module').createRequire(args.modulePath)
      const { openWindowsVaultKey } = requireModule(args.modulePath)
      const fs = requireModule('node:fs/promises'), path = requireModule('node:path'), crypto = requireModule('node:crypto')
      const key = await openWindowsVaultKey(args.store)
      try {
        const values = []
        for (const id of await fs.readdir(path.join(args.store, 'blobs'))) {
          const bytes = await fs.readFile(path.join(args.store, 'blobs', id)), cipher = crypto.createDecipheriv('aes-256-gcm', key, bytes.subarray(4, 16))
          cipher.setAAD(Buffer.from(id, 'hex')); cipher.setAuthTag(bytes.subarray(-16))
          values.push(Buffer.concat([cipher.update(bytes.subarray(16, -16)), cipher.final()]).toString())
        }
        return values.sort()
      } finally { key.fill(0) }
    }, { modulePath: resolve('out/main/key-service.js'), store })
    expect(decrypts).toEqual(['original fixture', 'shared fixture'])
  } finally { await app.close(); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) }
})

test('confirmed cleanup deletes nothing if the index becomes unreadable', async () => {
  test.setTimeout(60000)
  const root = await mkdtemp(join(tmpdir(), 'flashback-cleanup-corrupt-')), project = join(root, 'project'), runtime = join(root, 'runtime')
  await mkdir(project); await mkdir(runtime); await writeFile(join(project, 'file.txt'), 'fixture')
  const env = Object.fromEntries(Object.entries({ ...process.env, FLASHBACK_TEST_ROOT: runtime }).filter((entry): entry is [string, string] => entry[0] !== 'ELECTRON_RUN_AS_NODE' && entry[1] !== undefined))
  const app = await electron.launch({ args: ['.'], env })
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false }) }, project)
    await page.getByRole('button', { name: 'Choose project folder' }).click()
    await openHistory(page)
    await page.getByRole('button', { name: 'Create checkpoint' }).click(); await expect(page.getByRole('status')).toContainText('Complete')
    await page.getByLabel('Retention limit').fill('0'); await page.getByRole('button', { name: 'Save retention' }).click()
    await expect.poll(() => page.evaluate(() => window.flashback.getRetention())).toBe(0)
    await page.getByRole('button', { name: 'Preview cleanup' }).click(); await expect(page.getByText('Cleanup preview: 1 checkpoints')).toBeVisible()
    const vault = join(runtime, 'Flashback', 'vault'), store = join(vault, (await readdir(vault))[0])
    const index = join(store, 'index', 'index.enc'), corrupt = await readFile(index), blobs = await readdir(join(store, 'blobs'))
    corrupt[corrupt.length - 1] ^= 1; await writeFile(index, corrupt)
    await page.getByRole('button', { name: 'Delete previewed checkpoints' }).click()
    await expect(page.getByRole('alert')).toContainText('Cleanup could not finish')
    expect(await readFile(index)).toEqual(corrupt)
    expect(await readdir(join(store, 'blobs'))).toEqual(blobs)
  } finally { await app.close(); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) }
})
