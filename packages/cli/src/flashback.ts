import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { help, parseCommand, parseRun, safeDisplay } from './commands'
import { readControlBinding, sendControl } from './control-client'
import { spawn } from 'node:child_process'

async function main() {
  if (process.argv[2] === 'run') {
    const command = parseRun(process.argv.slice(2))
    if (!process.env.APPDATA) throw new Error('Windows profile unavailable.')
    const binding = await readControlBinding(join(process.env.APPDATA, 'Flashback', 'profile'))
    const result = await sendControl(binding, { command: 'watch-start', project: command.project })
    if (!result.watching) { console.log('Cancelled.'); return }
    console.log('Watching files. Changes have no verified agent or prompt attribution.')
    try {
      process.exitCode = await new Promise<number>((resolve, reject) => {
        const child = spawn(command.executable, command.args, { cwd: command.project, stdio: 'inherit', shell: false })
        child.once('error', reject); child.once('exit', code => resolve(code ?? 1))
      })
    } finally { await sendControl(binding, { command: 'watch-stop' }) }
    return
  }
  const request = parseCommand(process.argv.slice(2))
  if (request.command === 'help') { console.log(help); return }
  if (!process.env.APPDATA) throw new Error('Windows profile unavailable.')
  const binding = await readControlBinding(join(process.env.APPDATA, 'Flashback', 'profile'))
  if (request.command === 'undo') {
    const preview = await sendControl(binding, { command: 'undo-preview' })
    const operations = Array.isArray(preview.operations) ? preview.operations as { path: string; action: string }[] : []
    console.log(safeDisplay(preview.kind) + ' preview')
    for (const op of operations) console.log('  ' + safeDisplay(op.action) + ' ' + safeDisplay(op.path))
    if (Array.isArray(preview.conflicts)) for (const path of preview.conflicts) console.log('  Conflict: ' + safeDisplay(path))
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Undo requires an interactive terminal.')
    const input = createInterface({ input: process.stdin, output: process.stdout })
    let answer: string
    try { answer = await input.question('Continue to desktop confirmation? [y/N] ') } finally { input.close() }
    if (answer.trim().toLowerCase() !== 'y') { console.log('Cancelled.'); return }
    const result = await sendControl(binding, { command: 'undo-confirm', token: preview.token })
    console.log('Result: ' + safeDisplay(result.state)); return
  }
  const result = await sendControl(binding, request)
  console.log(JSON.stringify(result, null, 2))
}
void main().catch(() => { console.error('Flashback could not complete the command. Open the desktop app and check its connection and permissions. Use flashback --help for usage.'); process.exitCode = 1 })
