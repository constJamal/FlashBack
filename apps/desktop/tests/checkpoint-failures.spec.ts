import { openHistory } from './navigation'
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'flashback-desktop-failure-')))
  const project = join(root, 'project'), runtime = join(root, 'runtime')
  await mkdir(project); await mkdir(runtime); await writeFile(join(project, 'file.txt'), 'FIRST_TEST_CONTENT')
  const env = Object.fromEntries(Object.entries({ ...process.env, FLASHBACK_TEST_ROOT: runtime }).filter((entry): entry is [string, string] => entry[0] !== 'ELECTRON_RUN_AS_NODE' && entry[1] !== undefined))
  const launch = () => electron.launch({ args: ['.', `--user-data-dir=${join(root, 'ignored')}`], env })
  return { root, project, runtime, launch }
}

async function selectProject(app: ElectronApplication, page: Page, project: string) {
  await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }) }, project)
  await page.getByRole('button', { name: 'Choose project folder' }).click()
  await openHistory(page)
  await expect(page.getByTestId('project-path')).toHaveText(project)
}

async function configure(app: ElectronApplication, stage: string, behavior: string, marker: string, store = '', oldBlob = '') {
  await app.evaluate(async (_electron, args) => {
    const requireModule = process.getBuiltinModule('module').createRequire(args.modulePath)
    const service = requireModule(args.modulePath)
    const fs = requireModule('node:fs/promises')
    service.setTestCaptureHooks({ [args.stage]: async () => {
      if (args.behavior === 'pause') { await fs.writeFile(args.marker, 'ready'); await new Promise(() => { setInterval(() => {}, 1000) }) }
      if (args.behavior === 'corrupt') {
        const path = requireModule('node:path')
        const blobs = path.join(args.store, 'blobs')
        const latest = (await fs.readdir(blobs)).find((name: string) => /^[a-f0-9]{64}$/.test(name) && name !== args.oldBlob)
        if (!latest) throw new Error('new blob not found')
        await fs.writeFile(path.join(blobs, latest), Buffer.alloc(32))
        return
      }
      throw Object.assign(new Error('injected storage fault'), { code: args.behavior })
    } })
  }, { modulePath: resolve('out/main/key-service.js'), stage, behavior, marker, store, oldBlob })
}

test('desktop save rejects corrupted new content without damaging the older checkpoint', async () => {
  test.setTimeout(60000)
  const f = await fixture(); const app = await f.launch()
  try {
    const page = await app.firstWindow(); await selectProject(app, page, f.project)
    await page.getByRole('button', { name: 'Create checkpoint' }).click()
    await expect(page.getByRole('status')).toContainText('Complete')
    const vault = join(f.runtime, 'Flashback', 'vault'), store = join(vault, (await readdir(vault))[0])
    const index = join(store, 'index', 'index.enc'), before = await readFile(index)
    const oldBlob = (await readdir(join(store, 'blobs'))).find(name => /^[a-f0-9]{64}$/.test(name))!
    await writeFile(join(f.project, 'file.txt'), 'SECOND_TEST_CONTENT')
    await configure(app, 'afterBlob', 'corrupt', join(f.root, 'marker'), store, oldBlob)
    await page.getByRole('button', { name: 'Create checkpoint' }).click()
    await expect(page.getByRole('alert')).toContainText('Could not save')
    expect(await readFile(index)).toEqual(before)
    expect(await page.evaluate(() => window.flashback.listCheckpoints())).toHaveLength(1)
    await verifyOldBlob(app, store, oldBlob)
  } finally { await app.close(); await rm(f.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) }
})

test('desktop capture reports an exclusively locked file and preserves the older checkpoint', async () => {
  test.setTimeout(60000)
  const f = await fixture(); const app = await f.launch()
  let locker: ReturnType<typeof spawn> | undefined
  try {
    const page = await app.firstWindow(); await selectProject(app, page, f.project)
    await page.getByRole('button', { name: 'Create checkpoint' }).click()
    await expect(page.getByRole('status')).toContainText('Complete')
    const vault = join(f.runtime, 'Flashback', 'vault'), store = join(vault, (await readdir(vault))[0])
    const oldBlob = (await readdir(join(store, 'blobs'))).find(name => /^[a-f0-9]{64}$/.test(name))!
    const script = "$f=[IO.File]::Open($env:FLASHBACK_TEST_FILE,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None); try { [Console]::WriteLine('READY'); [void][Console]::In.ReadLine() } finally { $f.Dispose() }"
    locker = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { env: { ...process.env, FLASHBACK_TEST_FILE: join(f.project, 'file.txt') }, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
    const locked = locker
    await new Promise<void>((ready, reject) => {
      const timer = setTimeout(() => reject(new Error('test file lock unavailable')), 10000)
      locked.stdout!.once('data', () => { clearTimeout(timer); ready() })
      locked.once('error', reject)
      locked.once('exit', () => { clearTimeout(timer); reject(new Error('file lock exited early')) })
    })
    await page.getByRole('button', { name: 'Create checkpoint' }).click()
    await expect(page.getByRole('status')).toContainText('Complete with warnings')
    await expect(page.getByRole('status')).toContainText('file.txt')
    expect(await page.evaluate(() => window.flashback.listCheckpoints())).toHaveLength(2)
    await verifyOldBlob(app, store, oldBlob)
  } finally { locker?.kill(); await app.close(); await rm(f.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) }
})

async function verifyOldBlob(app: ElectronApplication, store: string, blob: string) {
  const valid = await app.evaluate(async (_electron, args) => {
    const requireModule = process.getBuiltinModule('module').createRequire(args.modulePath)
    const { openWindowsVaultKey } = requireModule(args.modulePath)
    const fs = requireModule('node:fs/promises'), path = requireModule('node:path'), crypto = requireModule('node:crypto')
    const key = await openWindowsVaultKey(args.store)
    try {
      const bytes = await fs.readFile(path.join(args.store, 'blobs', args.blob))
      const cipher = crypto.createDecipheriv('aes-256-gcm', key, bytes.subarray(4, 16))
      cipher.setAAD(Buffer.from(args.blob, 'hex')); cipher.setAuthTag(bytes.subarray(-16))
      return Buffer.concat([cipher.update(bytes.subarray(16, -16)), cipher.final()]).toString() === 'FIRST_TEST_CONTENT'
    } finally { key.fill(0) }
  }, { modulePath: resolve('out/main/key-service.js'), store, blob })
  expect(valid).toBe(true)
}

for (const code of ['ENOSPC', 'EACCES']) {
  test(`desktop save preserves prior checkpoint on injected ${code}`, async () => {
    test.setTimeout(60000)
    const f = await fixture(); const app = await f.launch()
    try {
      const page = await app.firstWindow(); await selectProject(app, page, f.project)
      await page.getByRole('button', { name: 'Create checkpoint' }).click()
      await expect(page.getByRole('status')).toContainText('Complete')
      const vault = join(f.runtime, 'Flashback', 'vault'), store = join(vault, (await readdir(vault))[0])
      const index = join(store, 'index', 'index.enc'), before = await readFile(index)
      const oldBlob = (await readdir(join(store, 'blobs'))).find(name => /^[a-f0-9]{64}$/.test(name))!
      await writeFile(join(f.project, 'file.txt'), 'SECOND_TEST_CONTENT')
      await configure(app, 'beforePublish', code, join(f.root, 'marker'))
      await page.getByRole('button', { name: 'Create checkpoint' }).click()
      await expect(page.getByRole('alert')).toContainText('Could not save')
      expect(await readFile(index)).toEqual(before)
      expect(await page.evaluate(() => window.flashback.listCheckpoints())).toHaveLength(1)
      await verifyOldBlob(app, store, oldBlob)
    } finally { await app.close(); await rm(f.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) }
  })
}

for (const stage of ['afterBlob', 'afterVerify', 'beforePublish']) {
  test(`desktop interruption at ${stage} preserves previous checkpoint`, async () => {
    test.setTimeout(60000)
    const f = await fixture(); let app = await f.launch()
    try {
      let page = await app.firstWindow(); await selectProject(app, page, f.project)
      await page.getByRole('button', { name: 'Create checkpoint' }).click()
      await expect(page.getByRole('status')).toContainText('Complete')
      const vault = join(f.runtime, 'Flashback', 'vault'), store = join(vault, (await readdir(vault))[0])
      const index = join(store, 'index', 'index.enc'), before = await readFile(index)
      const oldBlob = (await readdir(join(store, 'blobs'))).find(name => /^[a-f0-9]{64}$/.test(name))!
      await writeFile(join(f.project, 'file.txt'), 'SECOND_TEST_CONTENT')
      await app.close()
      const marker = join(f.root, 'ready')
      const driver = spawn(resolve('node_modules/node/bin/node.exe'), ['--import', 'tsx', resolve('apps/desktop/tests/crash-driver.ts'), f.project, f.runtime, marker, stage], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
      try {
        await expect.poll(async () => { try { return await readFile(marker, 'utf8') } catch { return '' } }, { timeout: 15000 }).toMatch(/^\d+$/)
        const exited = new Promise<void>((done, reject) => {
          const timer = setTimeout(() => reject(new Error('desktop did not exit')), 10000)
          driver.stdout.once('data', () => { clearTimeout(timer); done() })
          driver.once('error', reject)
        })
        process.kill(Number(await readFile(marker, 'utf8')))
        await exited
      } finally { driver.kill() }
      expect(await readFile(index)).toEqual(before)
      app = await f.launch(); page = await app.firstWindow(); await selectProject(app, page, f.project)
      expect(await page.evaluate(() => window.flashback.listCheckpoints())).toHaveLength(1)
      await verifyOldBlob(app, store, oldBlob)
      await page.getByRole('button', { name: 'Create checkpoint' }).click()
      await expect(page.getByRole('status')).toContainText('Complete')
      expect(await page.evaluate(() => window.flashback.listCheckpoints())).toHaveLength(2)
    } finally { if (app.process().exitCode === null) await app.close(); await rm(f.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) }
  })
}
