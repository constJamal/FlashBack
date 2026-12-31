import { openHistory } from './navigation'
import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('historical file and checkpoint previews can be cancelled without changes', async () => {
  test.setTimeout(90000)
  const root = await mkdtemp(join(tmpdir(), 'fb-history-restore-ui-')), project = join(root, 'project'), profile = join(root, 'profile')
  await mkdir(project); await mkdir(profile)
  const file = join(project, 'a.txt'); await writeFile(file, 'old')
  const env = Object.fromEntries(Object.entries({ ...process.env, FLASHBACK_TEST_ROOT: profile }).filter((e): e is [string, string] => e[0] !== 'ELECTRON_RUN_AS_NODE' && e[1] !== undefined))
  const app = await electron.launch({ args: ['.'], env })
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }) }, project)
    await page.getByRole('button', { name: 'Choose project folder' }).click()
    await openHistory(page)
    await page.getByRole('button', { name: 'Create checkpoint' }).click()
    await page.getByRole('button', { name: /1 files changed/ }).click()
    await expect(page.getByRole('button', { name: 'Preview file restore' })).toBeVisible()
    await writeFile(file, 'current')
    await page.getByRole('button', { name: 'Preview file restore' }).click()
    await expect(page.getByText('Restore preview', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Cancel preview' }).click()
    await page.getByRole('button', { name: 'Restore', exact: true }).click()
    await expect(page.getByText('Restore preview', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Cancel preview' }).click()
    expect(await readFile(file, 'utf8')).toBe('current')
  } finally { await app.close(); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) }
})
