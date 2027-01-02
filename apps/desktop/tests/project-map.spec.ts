import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openHistory } from './navigation'

test('explores recorded checkpoints from home without changing project files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fb-map-')), project = join(root, 'project'), profile = join(root, 'profile')
  await mkdir(project); await mkdir(profile)
  const file = join(project, 'sample.txt')
  await writeFile(file, 'first')
  const env = Object.fromEntries(Object.entries({ ...process.env, FLASHBACK_TEST_ROOT: profile })
    .filter((e): e is [string, string] => e[0] !== 'ELECTRON_RUN_AS_NODE' && e[1] !== undefined))
  const app = await electron.launch({ args: ['.'], env })
  try {
    const page = await app.firstWindow()
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.getByRole('button', { name: 'Skip tutorial' }).click()
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
    }, project)
    const map = page.getByRole('complementary', { name: 'Project map' })
    await expect(map).toBeVisible()
    await expect(map.getByText('Your checkpoints will appear here.')).toBeVisible()
    await page.getByRole('button', { name: 'Choose project folder' }).click()
    await openHistory(page)
    await page.getByRole('button', { name: 'Create checkpoint' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Complete' })).toBeVisible()
    await writeFile(file, 'second')
    await page.getByRole('button', { name: 'Create checkpoint' }).click()
    await expect(page.getByRole('button', { name: 'Create checkpoint' })).toBeEnabled()
    await page.getByRole('button', { name: 'Home', exact: true }).click()
    const picker = map.getByLabel('Open map checkpoint')
    await expect(picker.locator('option')).toHaveCount(3)
    if (process.env.FLASHBACK_UI_REVIEW) await page.screenshot({ path: process.env.FLASHBACK_UI_REVIEW, mask: [page.getByTestId('project-path')], maskColor: '#f8f9f7' })
    const canvas = map.getByLabel('Interactive project checkpoint map')
    const yaw = await canvas.getAttribute('data-yaw')
    await canvas.focus(); await page.keyboard.press('ArrowRight')
    await expect(canvas).not.toHaveAttribute('data-yaw', yaw!)
    await map.getByRole('button', { name: 'Zoom into map' }).click()
    await expect(canvas).not.toHaveAttribute('data-zoom', '1')
    await map.getByRole('button', { name: 'Reset map view' }).click()
    await expect(canvas).toHaveAttribute('data-zoom', '1')
    await page.getByRole('button', { name: 'Switch to dark theme' }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await page.getByRole('button', { name: 'Switch to light theme' }).click()
    await picker.selectOption({ index: 1 })
    await expect(page.getByRole('region', { name: 'Change preview' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Restore', exact: true })).toBeEnabled()
    expect(await readFile(file, 'utf8')).toBe('second')
  } finally { await app.close(); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) }
})
