import { _electron as electron } from '@playwright/test'
import { join, resolve } from 'node:path'
import { openHistory } from './navigation'

const [project, runtime, marker, stage] = process.argv.slice(2)
const env = Object.fromEntries(Object.entries({ ...process.env, FLASHBACK_TEST_ROOT: runtime }).filter((entry): entry is [string, string] => entry[0] !== 'ELECTRON_RUN_AS_NODE' && entry[1] !== undefined))
const app = await electron.launch({ args: ['.', `--user-data-dir=${join(runtime, 'ignored')}`], env })
app.process().once('exit', () => { process.stdout.write('EXITED\n') })
const page = await app.firstWindow()
await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }) }, project)
await page.getByRole('button', { name: 'Choose project folder' }).click()
await openHistory(page)
await app.evaluate(async (_electron, args) => {
  const requireModule = process.getBuiltinModule('module').createRequire(args.modulePath)
  const service = requireModule(args.modulePath), fs = requireModule('node:fs/promises')
  service.setTestCaptureHooks({ [args.stage]: async () => {
    await fs.writeFile(args.marker, String(process.pid))
    await new Promise(() => { setInterval(() => {}, 1000) })
  } })
}, { modulePath: resolve('out/main/key-service.js'), marker, stage })
await page.getByRole('button', { name: 'Create checkpoint' }).click()
await new Promise(() => { setInterval(() => {}, 1000) })
