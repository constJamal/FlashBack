import { _electron as electron } from '@playwright/test'
import { resolve } from 'node:path'
import { openHistory } from './navigation'

const [project, runtime, marker] = process.argv.slice(2)
const env = Object.fromEntries(Object.entries({ ...process.env, FLASHBACK_TEST_ROOT: runtime }).filter((entry): entry is [string, string] => entry[0] !== 'ELECTRON_RUN_AS_NODE' && entry[1] !== undefined))
const app = await electron.launch({ args: ['.'], env })
app.process().once('exit', () => { process.stdout.write('EXITED\n') })
const page = await app.firstWindow()
await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false }) }, project)
await page.getByRole('button', { name: 'Choose project folder' }).click()
await openHistory(page)
await app.evaluate(`(() => {
  const requireModule = process.getBuiltinModule('module').createRequire(${JSON.stringify(resolve('out/main/key-service.js'))});
  const service = requireModule(${JSON.stringify(resolve('out/main/key-service.js'))});
  const fs = requireModule('node:fs/promises');
  service.setTestCleanupHooks({ afterDelete: async () => {
    await fs.writeFile(${JSON.stringify(marker)}, String(process.pid));
    await new Promise(() => { setInterval(() => {}, 1000); });
  }});
})()`)
await page.getByRole('button', { name: 'Preview cleanup' }).click()
await page.getByRole('button', { name: 'Delete previewed checkpoints' }).click()
await new Promise(() => { setInterval(() => {}, 1000) })
