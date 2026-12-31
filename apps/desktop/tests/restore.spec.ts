import { openHistory } from './navigation'
import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('preview, confirm, restart, undo and redo a checkpoint in a disposable project', async () => {
  test.setTimeout(90000)
  const root = await mkdtemp(join(tmpdir(), 'flashback-desktop-restore-')), project = join(root, 'project'), runtime = join(root, 'runtime')
  await mkdir(project); await mkdir(runtime); await writeFile(join(project, 'a.txt'), 'original')
  const env = Object.fromEntries(Object.entries({ ...process.env, FLASHBACK_TEST_ROOT: runtime }).filter((entry): entry is [string, string] => entry[0] !== 'ELECTRON_RUN_AS_NODE' && entry[1] !== undefined))
  let app = await electron.launch({ args: ['.'], env })
  try {
    let page = await app.firstWindow()
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
      dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false })
    }, project)
    await page.getByRole('button', { name: 'Choose project folder' }).click()
    await openHistory(page)
    await page.getByRole('button', { name: 'Create checkpoint' }).click()
    await expect.poll(() => page.evaluate(() => window.flashback.listCheckpoints().then(x => x.length))).toBe(1)
    await writeFile(join(project, 'a.txt'), 'current')
    await page.getByRole('button', { name: /1 files/ }).first().click()
    await page.getByRole('button', { name: 'Preview file restore' }).click()
    await expect(page.getByRole('heading', { name: 'Restore preview' })).toBeVisible({ timeout: 20000 })
    expect(await readFile(join(project, 'a.txt'), 'utf8')).toBe('current')
    await page.getByRole('button', { name: 'Confirm restore' }).click()
    await expect(page.getByText('Cancelled.', { exact: true })).toBeVisible({ timeout: 20000 })
    expect(await readFile(join(project, 'a.txt'), 'utf8')).toBe('current')
    await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false }) })
    await page.getByRole('button', { name: /1 files/ }).first().click()
    await page.getByRole('button', { name: 'Restore', exact: true }).click()
    await page.getByRole('button', { name: 'Confirm restore' }).click()
    await expect(page.getByText('Operation completed.', { exact: true })).toBeVisible({ timeout: 20000 })
    expect(await readFile(join(project, 'a.txt'), 'utf8')).toBe('original')
    await app.close()
    app = await electron.launch({ args: ['.'], env }); page = await app.firstWindow()
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
      dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false })
    }, project)
    await page.getByRole('button', { name: 'Choose project folder' }).click()
    await openHistory(page)
    await page.getByRole('button', { name: 'Preview undo restore' }).click()
    await page.getByRole('button', { name: 'Confirm undo' }).click()
    await expect(page.getByText('Operation completed.', { exact: true })).toBeVisible({ timeout: 20000 })
    expect(await readFile(join(project, 'a.txt'), 'utf8')).toBe('current')
    await page.getByRole('button', { name: 'Preview redo restore' }).click()
    await page.getByRole('button', { name: 'Confirm redo' }).click()
    await expect(page.getByText('Operation completed.', { exact: true })).toBeVisible({ timeout: 20000 })
    expect(await readFile(join(project, 'a.txt'), 'utf8')).toBe('original')
    await expect(page.getByRole('region', { name: 'Restore history' })).toContainText('Redo')
    expect((await page.evaluate(() => window.flashback.restoreState())).events.map(e => e.kind)).toEqual(['restore', 'undo', 'redo'])
  } finally { await app.close().catch(() => {}); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) }
})

test('a changed project invalidates the desktop preview', async () => {
  test.setTimeout(60000)
  const root = await mkdtemp(join(tmpdir(), 'flashback-desktop-stale-')), project = join(root, 'project'), runtime = join(root, 'runtime')
  await mkdir(project); await mkdir(runtime); await writeFile(join(project, 'a.txt'), 'original')
  const env = Object.fromEntries(Object.entries({ ...process.env, FLASHBACK_TEST_ROOT: runtime }).filter((entry): entry is [string, string] => entry[0] !== 'ELECTRON_RUN_AS_NODE' && entry[1] !== undefined))
  const app = await electron.launch({ args: ['.'], env })
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
      dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false })
    }, project)
    await page.getByRole('button', { name: 'Choose project folder' }).click()
    await openHistory(page)
    await page.getByRole('button', { name: 'Create checkpoint' }).click()
    await expect.poll(() => page.evaluate(() => window.flashback.listCheckpoints().then(x => x.length))).toBe(1)
    await writeFile(join(project, 'a.txt'), 'current')
    await page.getByRole('button', { name: /1 files/ }).first().click()
    await page.getByRole('button', { name: 'Restore', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Restore preview' })).toBeVisible({ timeout: 20000 })
    await writeFile(join(project, 'a.txt'), 'external')
    await page.getByRole('button', { name: 'Confirm restore' }).click()
    await expect(page.getByRole('alert')).toContainText('Restore could not finish')
    expect(await readFile(join(project, 'a.txt'), 'utf8')).toBe('external')
  } finally { await app.close(); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) }
})


