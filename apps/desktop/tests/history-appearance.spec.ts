import { openHistory } from './navigation'
import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtemp, mkdir, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('history controls remain usable with keyboard, themes and a narrow window', async () => {
  test.setTimeout(90000)
  const root = await mkdtemp(join(tmpdir(), 'fb-history-appearance-')), project = join(root, 'project'), profile = join(root, 'profile')
  await mkdir(project); await mkdir(profile)
  await writeFile(join(project, 'example.txt'), 'sample')
  const env = Object.fromEntries(Object.entries({ ...process.env, FLASHBACK_TEST_ROOT: profile }).filter((e): e is [string, string] => e[0] !== 'ELECTRON_RUN_AS_NODE' && e[1] !== undefined))
  const app = await electron.launch({ args: ['.'], env })
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }) }, project)
    await page.getByRole('button', { name: 'Choose project folder' }).click()
    await openHistory(page)
    await page.getByRole('button', { name: 'Create checkpoint' }).click()
    const checkpoint = page.getByRole('button', { name: /1 files changed/ })
    await expect(checkpoint).toBeVisible()
    await checkpoint.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('region', { name: 'Historical files' })).toBeVisible()
    await page.getByRole('button', { name: 'Switch to dark theme' }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await page.getByRole('button', { name: 'Switch to light theme' }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 650))
    await expect(page.getByLabel('Flashback branch')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Restore', exact: true })).toBeEnabled()
    expect(await readFile(join(project, 'example.txt'), 'utf8')).toBe('sample')
    await page.getByRole('button', { name: '3D graph' }).click()
    await page.getByRole('button', { name: 'Switch to dark theme' }).click()
    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await page.getByLabel('Saved projects').selectOption({ index: 1 })
    await openHistory(page)
    await expect(page.getByRole('region', { name: 'Interactive 3D timeline' })).toBeVisible()
    expect(await readFile(join(project, 'example.txt'), 'utf8')).toBe('sample')
  } finally { await app.close(); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) }
})
