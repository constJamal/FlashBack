import { openHistory } from './navigation'
import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('expands and selects historical files without modifying working files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fb-tree-desktop-')), project = join(root, 'project'), profile = join(root, 'profile')
  await mkdir(join(project, 'src'), { recursive: true }); await mkdir(profile)
  const file = join(project, 'src', 'a.txt'); await writeFile(file, 'saved')
  const env = Object.fromEntries(Object.entries({ ...process.env, FLASHBACK_TEST_ROOT: profile }).filter((e): e is [string, string] => e[0] !== 'ELECTRON_RUN_AS_NODE' && e[1] !== undefined))
  const app = await electron.launch({ args: ['.'], env })
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }) }, project)
    await page.getByRole('button', { name: 'Choose project folder' }).click()
    await openHistory(page)
    await page.getByRole('button', { name: 'Create checkpoint' }).click()
    await page.getByRole('button', { name: /1 files changed/ }).click()
    await page.getByText('src', { exact: true }).click()
    await page.getByRole('button', { name: /a.txt/ }).click()
    await expect(page.getByText(/txt · \d+ bytes/)).toBeVisible()
    await page.getByRole('button', { name: '3D structure' }).click()
    const structure = page.getByRole('region', { name: 'Historical project structure' })
    await expect(structure).toBeVisible()
    await structure.getByRole('button', { name: 'src folder' }).click()
    await expect(structure.getByRole('button', { name: /src\/a.txt/ })).toHaveCount(0)
    await structure.getByRole('button', { name: 'src folder' }).click()
    await structure.getByRole('button', { name: /src\/a.txt/ }).click()
    await page.getByRole('button', { name: 'File tree' }).click()
    expect(await readFile(file, 'utf8')).toBe('saved')
  } finally { await app.close(); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) }
})
