import { _electron as electron, expect } from '@playwright/test'
import { mkdtemp, realpath, mkdir, writeFile, access, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = await realpath(await mkdtemp(join(tmpdir(), 'flashback-desktop-probe-')))
const project = join(root, 'project'), profile = join(root, 'runtime')
let app, output = ''
try {
  await mkdir(project); await mkdir(profile)
  await writeFile(join(project, 'sample.txt'), 'Synthetic fixture')
  const env = Object.fromEntries(Object.entries({ ...process.env, FLASHBACK_TEST_ROOT: profile,
    FLASHBACK_TEST_CONTROL: '1', FLASHBACK_TEST_DIAGNOSTICS: '1' })
    .filter(([k, v]) => k.toUpperCase() !== 'ELECTRON_RUN_AS_NODE' && v !== undefined))
  app = await electron.launch({ args: ['.'], env })
  app.process().stderr?.on('data', chunk => { output = (output + chunk.toString()).slice(-16000) })
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false })
  }, project)
  const page = await app.firstWindow()
  await page.getByRole('button', { name: 'Choose project folder' }).click()
  await page.getByTestId('project-path').waitFor()
  await page.locator('nav details summary').click()
  await page.getByRole('button', { name: 'History', exact: true }).click()
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(page.getByText('Codex · waiting')).toBeVisible({ timeout: 240000 })
  await access(join(profile, 'profile', 'control-binding.dpapi'))
  console.log('Desktop connection and control binding verified.')
} finally {
  await app?.close().catch(() => {})
  const markers = output.split(/\r?\n/).flatMap(line => line.match(/\[flashback-probe\] [a-z-]+ [A-Z_a-z0-9]+ [a-z]+/)?.[0] ?? [])
  for (const marker of markers) console.log(marker)
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
}
