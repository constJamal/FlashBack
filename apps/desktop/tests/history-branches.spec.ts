import { openHistory } from './navigation'
import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('selects and renames a persisted branch without changing working files', async () => {
  test.setTimeout(90000)
  const root = await mkdtemp(join(tmpdir(), 'fb-branch-desktop-')), project = join(root, 'project'), profile = join(root, 'profile')
  await mkdir(project); await mkdir(profile)
  const file = join(project, 'a.txt'); await writeFile(file, 'A')
  const env = Object.fromEntries(Object.entries({ ...process.env, FLASHBACK_TEST_ROOT: profile }).filter((e): e is [string, string] => e[0] !== 'ELECTRON_RUN_AS_NODE' && e[1] !== undefined))
  let app = await electron.launch({ args: ['.'], env })
  try {
    let page = await app.firstWindow()
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
      dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false })
    }, project)
    await page.getByRole('button', { name: 'Choose project folder' }).click()
    await openHistory(page)
    await page.getByRole('button', { name: 'Create checkpoint' }).click()
    await expect(page.getByRole('button', { name: /1 files changed/ })).toBeVisible()
    const first = (await page.evaluate(() => window.flashback.listCheckpoints()))[0].id
    await writeFile(file, 'B')
    await page.getByRole('button', { name: 'Create checkpoint' }).click()
    await expect.poll(async () => (await page.evaluate(() => window.flashback.listCheckpoints())).length).toBe(2)
    const preview = await page.evaluate(id => window.flashback.previewRestore({ kind: 'checkpoint', checkpoint: id }), first)
    expect((await page.evaluate(token => window.flashback.confirmRestore(token), preview.token)).state).toBe('completed')
    await writeFile(file, 'C')
    await page.getByRole('button', { name: 'Create checkpoint' }).click()
    await expect.poll(async () => (await page.evaluate(() => window.flashback.timeline())).branches
      .filter(b => b.from === first && b.head !== first).length).toBe(1)
    const branches = await page.evaluate(() => window.flashback.timeline())
    expect(branches.branches.length).toBe(2)
    const fork = branches.branches.find(b => b.from === first)!
    await page.getByLabel('Flashback branch').selectOption(fork.id)
    await page.getByRole('button', { name: 'Rename branch' }).click()
    await page.getByLabel('Branch name').fill('Experiment')
    await page.getByRole('button', { name: 'Save name' }).click()
    await expect(page.getByLabel('Flashback branch')).toContainText('Experiment')
    await page.getByLabel('Flashback branch').selectOption('')
    expect(await readFile(file, 'utf8')).toBe('C')
    const saved = (await page.evaluate(() => window.flashback.savedProjects()))[0].id
    await app.close()
    app = await electron.launch({ args: ['.'], env })
    page = await app.firstWindow()
    await page.evaluate(id => window.flashback.openSavedProject(id), saved)
    const reopened = await page.evaluate(() => window.flashback.timeline())
    expect(reopened.branches.some(b => b.name === 'Experiment')).toBe(true)
    expect(await readFile(file, 'utf8')).toBe('C')
  } finally { await app.close(); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) }
})
