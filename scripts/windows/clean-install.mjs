import { chromium } from '@playwright/test'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { access, mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises'
import { appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createServer } from 'node:net'
import assert from 'node:assert/strict'

// This test installs and uninstalls software. It is intentionally restricted
// to a fresh GitHub-hosted Windows runner and refuses existing app data.
if (process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_OS !== 'Windows' ||
    process.env.RUNNER_ENVIRONMENT !== 'github-hosted') {
  throw new Error('Clean-install tests require a GitHub-hosted Windows runner.')
}
const local = process.env.LOCALAPPDATA, roaming = process.env.APPDATA, system = process.env.SystemRoot
assert(local && roaming && system && /^[a-f0-9]{40}$/.test(process.env.GITHUB_SHA ?? ''))
const install = join(local, 'Programs', 'Flashback')
const vault = join(local, 'Flashback', 'vault')
const profile = join(roaming, 'Flashback', 'profile')
for (const path of [install, vault, profile, join(local, 'Flashback', 'portable-cache')]) {
  try { await access(path); throw new Error('Runner already contains Flashback data; refusing to proceed.') }
  catch (error) { if (error.code !== 'ENOENT') throw error }
}
const execute = promisify(execFile)
const powershell = join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const helper = resolve('scripts/windows/wait-dialog.ps1')
const allowed = new Set(['SYSTEMROOT', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP', 'LOCALAPPDATA', 'APPDATA',
  'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)',
  'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE'])
const env = Object.fromEntries(Object.entries(process.env).filter(([key, value]) =>
  value !== undefined && allowed.has(key.toUpperCase())))
env.PATH = join(system, 'System32')
const root = await mkdtemp(join(tmpdir(), 'flashback-clean-'))
const project = join(root, 'project')
await mkdir(project)
await writeFile(join(project, 'sample.txt'), 'Synthetic checkpoint content')
const setup = resolve('release/Flashback-Setup.exe')
const portable = resolve('release/Flashback-Portable.exe')
const fixture = resolve('release/test-fixtures/Flashback-Setup.exe')
const installed = join(install, 'Flashback.exe')
const uninstaller = join(install, 'Flashback-Uninstall.exe')
const results = []
function record(name) {
  results.push(name)
  console.log('PASS ' + name)
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, '- PASS ' + name + '\n')
  }
}
function dialog(title, button, message = '', folder = '') {
  return execute(powershell, ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass',
    '-File', helper, '-Title', title, '-Button', button, '-Message', message, '-Folder', folder],
  { env, windowsHide: true, timeout: 70000 })
}
function start(file, args = []) {
  const child = spawn(file, args, { env, stdio: ['ignore', 'ignore', 'pipe'] })
  child.stderr?.on('data', chunk => {
    for (const line of chunk.toString().split(/\r?\n/)) {
      if (/^launcher: (preparing runtime|starting runtime)$|^launcher failure: [A-Za-z]+Exception -?\d+$|^uninstall: maintenance failed \d+$|^uninstall failure: [A-Za-z]+Exception -?\d+$/.test(line)) console.log(line)
    }
  })
  const done = new Promise((resolveDone, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error('Packaged launcher did not exit.')) }, 600000)
    child.once('error', reject)
    child.once('exit', code => { clearTimeout(timer); resolveDone(code) })
  })
  return { child, done }
}
async function installWith(file) {
  const process = start(file, ['--install'])
  assert.equal(await process.done, 0)
  await access(installed)
}
async function uninstall(keep) {
  assert(keep, 'History deletion requires the interactive UI.')
  const process = start(uninstaller, ['--keep-history'])
  const code = await process.done
  assert.equal(code, 0)
  const deadline = Date.now() + 180000
  while (Date.now() < deadline) {
    try { await access(installed) } catch (error) { if (error.code === 'ENOENT') break; throw error }
    await new Promise(r => setTimeout(r, 1000))
  }
  await access(vault)
  if (keep) {
    await assert.rejects(access(installed), { code: 'ENOENT' })
  } else await access(installed)
}
async function freePort() {
  const server = createServer()
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  await new Promise(r => server.close(r))
  return port
}
async function launch(file, version) {
  console.log('Launching packaged version ' + version)
  const port = await freePort()
  const process = start(file, ['--remote-debugging-address=127.0.0.1', '--remote-debugging-port=' + port, '--open-project', project])
  assert.equal(await process.done, 0)
  let browser
  const deadline = Date.now() + 45000
  while (!browser && Date.now() < deadline) {
    try { browser = await chromium.connectOverCDP('http://127.0.0.1:' + port, { timeout: 1500 }) }
    catch { await new Promise(r => setTimeout(r, 500)) }
  }
  assert(browser, 'Packaged app did not expose its local test connection.')
  const context = browser.contexts()[0]
  assert(context, 'Packaged app has no browser context.')
  const page = context.pages()[0] ?? await context.waitForEvent('page', { timeout: 120000 })
  await page.getByRole('button', { name: 'About', exact: true }).waitFor({ timeout: 120000 })
  assert(page, 'Packaged app has no window.')
  await page.getByRole('button', { name: 'About', exact: true }).click()
  await page.getByRole('region', { name: 'About Flashback' }).waitFor()
  const about = await page.getByRole('region', { name: 'About Flashback' }).innerText()
  assert(about.includes(version) && about.includes(processEnvCommit), 'About build provenance mismatch.')
  await page.getByRole('button', { name: 'About', exact: true }).click()
  const close = async () => {
    const session = await browser.newBrowserCDPSession()
    const processes = await session.send('SystemInfo.getProcessInfo')
    const pid = processes.processInfo.find(p => p.type === 'browser')?.id
    assert(pid, 'Could not identify the packaged app process.')
    await session.send('Browser.close').catch(() => {})
    await browser.close().catch(() => {})
    const deadline = Date.now() + 180000
    while (Date.now() < deadline) {
      try { globalThis.process.kill(pid, 0) }
      catch (error) { if (error.code === 'ESRCH') return; throw error }
      await new Promise(r => setTimeout(r, 500))
    }
    throw new Error('Packaged app did not finish shutting down.')
  }
  return { page, close }
}
const processEnvCommit = process.env.GITHUB_SHA
async function chooseProject(page) {
  const chooser = dialog('Choose a project folder', 'Select Folder', '', project)
  await page.getByRole('button', { name: 'Choose project folder' }).click()
  await chooser
  await page.getByTestId('project-path').waitFor()
}
async function history(page) {
  await page.locator('nav details summary').click()
  await page.getByRole('button', { name: 'History', exact: true }).click()
}
async function save(page) {
  await history(page)
  const button = page.getByRole('button', { name: 'Create checkpoint' })
  await button.click({ timeout: 45000 })
  await page.getByText('Complete', { exact: true }).waitFor({ timeout: 45000 })
  const entries = await page.evaluate(() => window.flashback.listCheckpoints())
  assert(entries.length > 0)
  return entries[0].id
}
async function reopen(page, id) {
  await page.getByLabel('Saved projects').selectOption({ label: 'project' })
  await page.getByTestId('project-path').waitFor()
  const entries = await page.evaluate(() => window.flashback.listCheckpoints())
  assert(entries.some(e => e.id === id), 'Checkpoint did not survive restart or upgrade.')
  await history(page)
  await page.locator('.timeline-item').first().waitFor()
}
let app
try {
  await installWith(setup)
  record('Current installer on clean Windows Server')
  app = await launch(installed, '1.0.0')
  await app.page.getByRole('heading', { name: 'Welcome to Flashback' }).waitFor()
  await app.page.getByRole('button', { name: 'Skip tutorial' }).click()
  await app.page.getByLabel('Saved projects').selectOption({ label: 'project' })
  await app.page.getByTestId('project-path').waitFor()
  const first = await save(app.page)
  await app.close(); app = null
  app = await launch(installed, '1.0.0')
  await reopen(app.page, first)
  await app.close(); app = null
  record('Installed launch, tutorial, checkpoint and restart')
  console.log('UNVERIFIED history deletion question: Windows runner has no accessible interactive desktop')
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY,
    '- UNVERIFIED history deletion question: interactive desktop unavailable.\n')
  await uninstall(true)
  record('Uninstall keeping history')
  app = await launch(portable, '1.0.0')
  await reopen(app.page, first)
  await app.close(); app = null
  record('Portable launch with Node absent from PATH')
  await installWith(fixture)
  app = await launch(installed, '0.9.0')
  await app.page.getByLabel('Saved projects').selectOption({ label: 'project' })
  await app.page.getByTestId('project-path').waitFor()
  await writeFile(join(project, 'sample.txt'), 'Synthetic upgrade fixture content')
  const older = await save(app.page)
  await app.close(); app = null
  await installWith(setup)
  app = await launch(installed, '1.0.0')
  await reopen(app.page, older)
  await app.close(); app = null
  assert.equal(await readFile(join(project, 'sample.txt'), 'utf8'), 'Synthetic upgrade fixture content')
  record('Upgrade from synthetic 0.9.0 fixture preserves checkpoint history')
  await uninstall(true)
  record('Post-upgrade uninstall keeps history')
} finally {
  if (app) await app.close().catch(() => {})
  console.log('Completed clean-install checks: ' + results.length)
}
