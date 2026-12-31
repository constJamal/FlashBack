import { openHistory } from './navigation'
import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('renders untrusted historical text and compares the working file without writing', async () => {
  test.setTimeout(90000)
  const root = await mkdtemp(join(tmpdir(), 'fb-diff-desktop-')), project = join(root, 'project'), profile = join(root, 'profile')
  await mkdir(project); await mkdir(profile)
  const file = join(project, 'a.txt'), payload = '<img src=x onerror=alert(1)>'
  await writeFile(file, payload)
  const env = Object.fromEntries(Object.entries({ ...process.env, FLASHBACK_TEST_ROOT: profile }).filter((e): e is [string, string] => e[0] !== 'ELECTRON_RUN_AS_NODE' && e[1] !== undefined))
  const app = await electron.launch({ args: ['.'], env })
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }) }, project)
    await page.getByRole('button', { name: 'Choose project folder' }).click()
    await openHistory(page)
    await page.getByRole('button', { name: 'Create checkpoint' }).click()
    await page.getByRole('button', { name: /1 files changed/ }).click()
    await expect(page.locator('.code-view')).toContainText(payload)
    await expect(page.locator('.code-view img')).toHaveCount(0)
    await writeFile(file, 'working')
    await page.getByLabel('Compare with').selectOption('working')
    await page.getByLabel('View', { exact: true }).selectOption('side')
    await expect(page.locator('.code-view')).toContainText('working')
    expect(await readFile(file, 'utf8')).toBe('working')
  } finally { await app.close(); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) }
})
