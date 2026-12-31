import { openHistory } from './navigation'
import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('saved projects, chronological history and filtering survive restart', async () => {
  test.setTimeout(90000)
  const root = await mkdtemp(join(tmpdir(), 'fb-timeline-desktop-')), a = join(root, 'alpha'), b = join(root, 'beta'), profile = join(root, 'profile')
  await mkdir(a); await mkdir(b); await mkdir(profile)
  await writeFile(join(a, 'a.txt'), 'first'); await writeFile(join(b, 'b.txt'), 'other')
  const env = Object.fromEntries(Object.entries({ ...process.env, FLASHBACK_TEST_ROOT: profile }).filter((e): e is [string, string] => e[0] !== 'ELECTRON_RUN_AS_NODE' && e[1] !== undefined))
  let app = await electron.launch({ args: ['.'], env })
  try {
    const select = async (path: string) => {
      const page = await app.firstWindow()
      await app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }) }, path)
      await page.getByRole('button', { name: /Choose project folder|Change project folder/ }).click()
      await openHistory(page)
      return page
    }
    let page = await select(a)
    await page.getByRole('button', { name: 'Create checkpoint' }).click()
    await expect(page.getByRole('button', { name: /1 files changed/ })).toBeVisible()
    await writeFile(join(a, 'a.txt'), 'second')
    await page.getByRole('button', { name: 'Create checkpoint' }).click()
    await expect(page.getByRole('button', { name: /1 files changed/ })).toHaveCount(2)
    await select(b)
    await expect(page.getByText('No checkpoints yet')).toBeVisible()
    await app.close(); app = await electron.launch({ args: ['.'], env }); page = await app.firstWindow()
    await page.getByLabel('Saved projects').selectOption({ label: 'alpha' })
    await openHistory(page)
    await expect(page.getByRole('button', { name: /1 files changed/ })).toHaveCount(2)
    await page.getByLabel('Filter history').fill('manual')
    await expect(page.getByRole('button', { name: /1 files changed/ })).toHaveCount(2)
    await page.getByRole('button', { name: /1 files changed/ }).first().click()
    await expect(page.getByRole('button', { name: /a\.txt modified/ })).toBeVisible()
  } finally { await app.close(); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) }
})
