import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readControlBinding, sendControl } from '../../../packages/cli/src/control-client'
import { openHistory } from './navigation'

test('CLI uses authenticated desktop commands and the same confirmed undo', async () => {
  test.setTimeout(600000)
  const root = await mkdtemp(join(tmpdir(), 'fb-cli-')), project = join(root, 'project'), profile = join(root, 'profile')
  await mkdir(project); await mkdir(profile)
  const file = join(project, 'sample.txt')
  await writeFile(file, 'before')
  const env = Object.fromEntries(Object.entries({ ...process.env, FLASHBACK_TEST_ROOT: profile, FLASHBACK_TEST_CONTROL: '1' })
    .filter((e): e is [string, string] => e[0] !== 'ELECTRON_RUN_AS_NODE' && e[1] !== undefined))
  const app = await electron.launch({ args: ['.'], env })
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
      dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false })
    }, project)
    let binding: Awaited<ReturnType<typeof readControlBinding>> | undefined
    await expect.poll(async () => {
      try { binding = await readControlBinding(join(profile, 'profile')); return true } catch { return false }
    }, { timeout: 180000 }).toBe(true)
    const local = binding!
    const send = async (request: { command: string; [key: string]: unknown }) => {
      try { return await sendControl(local, request) }
      catch { throw new Error('Desktop command failed: ' + request.command) }
    }
    expect(await send({ command: 'status' })).toMatchObject({ state: 'disconnected' })
    await expect(sendControl({ ...local, token: '0'.repeat(64) }, { command: 'status' })).rejects.toThrow()
    await send({ command: 'connect', project, source: 'codex' })
    const connection = await page.evaluate(() => window.flashback.testConnection())
    expect(['waiting', 'incomplete']).toContain(connection.state)
    expect(await send({ command: 'history' })).toHaveProperty('sessions')
    await send({ command: 'disconnect' })
    expect(await send({ command: 'watch-start', project })).toMatchObject({ watching: true })
    await writeFile(file, 'external change')
    expect(await send({ command: 'watch-stop' })).toMatchObject({ watching: false })
    expect(await send({ command: 'history' })).toMatchObject({ unknown: expect.any(Number) })
    expect((await send({ command: 'history' })).unknown).toBeGreaterThan(0)
    await writeFile(file, 'before')
    await page.getByRole('button', { name: 'Choose project folder' }).click()
    await openHistory(page)
    const existing = new Set((await page.evaluate(() => window.flashback.listCheckpoints())).map(c => c.id))
    await page.getByRole('button', { name: 'Create checkpoint' }).click()
    await expect.poll(async () => (await page.evaluate(() => window.flashback.listCheckpoints())).filter(c => !existing.has(c.id)).length).toBe(1)
    const checkpoint = (await page.evaluate(() => window.flashback.listCheckpoints())).find(c => !existing.has(c.id))!.id
    await writeFile(file, 'after')
    const preview = await page.evaluate(id => window.flashback.previewRestore({ kind: 'checkpoint', checkpoint: id }), checkpoint)
    await page.evaluate(token => window.flashback.confirmRestore(token), preview.token)
    const undo = await send({ command: 'undo-preview' })
    expect(undo.operations).toEqual(expect.arrayContaining([expect.objectContaining({ path: 'sample.txt' })]))
    expect(await readFile(file, 'utf8')).toBe('before')
    expect(await send({ command: 'undo-confirm', token: undo.token })).toMatchObject({ state: 'completed' })
    expect(await readFile(file, 'utf8')).toBe('after')
  } finally { await app.close(); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) }
})
