import { openHistory } from './navigation'
import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('project exclusion settings survive restart and apply to a checkpoint', async () => {
  test.setTimeout(60000)
  const root = await mkdtemp(join(tmpdir(), 'fb-desktop-policy-')), project = join(root, 'project'), runtime = join(root, 'runtime')
  await mkdir(project); await mkdir(runtime)
  await mkdir(join(project, 'private')); await writeFile(join(project, 'private', 'secret.txt'), 'private')
  await writeFile(join(project, 'visible.txt'), 'visible')
  const env = Object.fromEntries(Object.entries({ ...process.env, FLASHBACK_TEST_ROOT: runtime }).filter((entry): entry is [string, string] => entry[0] !== 'ELECTRON_RUN_AS_NODE' && entry[1] !== undefined))
  const launch = () => electron.launch({ args: ['.'], env })
  let app = await launch()
  try {
    const select = async () => {
      const page = await app.firstWindow()
      await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }) }, project)
      await page.getByRole('button', { name: 'Choose project folder' }).click()
      await openHistory(page)
      return page
    }
    let page = await select()
    await expect(page.getByText(/Estimated first save/)).toBeVisible()
    await page.getByText('Included and excluded paths').click()
    await expect(page.getByText(/secret[.]txt/)).toBeVisible()
    await page.getByLabel('Excluded names or paths').fill('private')
    await page.getByLabel('Maximum file size').fill('2')
    await page.getByRole('button', { name: 'Save exclusions' }).click()
    await expect(page.getByText('Project exclusions saved.')).toBeVisible()
    await page.getByText(/Estimated first save/).waitFor()
    await page.getByText('Included and excluded paths').click()
    await expect(page.getByText(/private.*excluded by project settings/)).toBeVisible()
    await app.close(); app = await launch(); page = await select()
    await expect(page.getByLabel('Excluded names or paths')).toHaveValue('private')
    await expect(page.getByLabel('Maximum file size')).toHaveValue('2')
    await page.getByRole('button', { name: 'Create checkpoint' }).click()
    await expect(page.getByRole('status')).toContainText('Complete with warnings')
    const entries = await page.evaluate(() => window.flashback.listCheckpoints())
    expect(entries[0].files).toEqual(['visible.txt'])
    expect(entries[0].skipped.map(s => s.path)).toContain('private')
  } finally { await app.close(); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) }
})
