import { resolve } from 'node:path'

export const help = `Flashback
  flashback connect [project] [--agent codex|claude]
  flashback status
  flashback history
  flashback undo
  flashback disconnect
  flashback run --project <folder> -- <executable> [arguments]
  flashback --help

Open the Flashback desktop app first. Changes require confirmation in the app.`

export function parseCommand(args: string[]): Record<string, string> {
  const [command, ...rest] = args
  if (!command || command === '--help' || command === '-h') return { command: 'help' }
  if (['status', 'history', 'undo', 'disconnect'].includes(command) && !rest.length) return { command }
  if (command === 'connect') {
    let project = '.', source = 'codex', hasProject = false
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === '--agent') {
        source = rest[++i]
        if (!['codex', 'claude'].includes(source)) throw new Error('Choose codex or claude.')
      } else {
        if (hasProject || rest[i].startsWith('-')) throw new Error('Invalid connect arguments.')
        project = rest[i]; hasProject = true
      }
    }
    return { command, project: resolve(project), source }
  }
  throw new Error('Unknown command or arguments. Use flashback --help.')
}

export function safeDisplay(value: unknown) {
  return String(value ?? '').replace(/[\x00-\x1f\x7f-\x9f]/g, ' ')
}

export function parseRun(args: string[]) {
  if (args[0] !== 'run' || args[1] !== '--project' || !args[2] || args[3] !== '--' || !args[4] || args[4].startsWith('-'))
    throw new Error('Use flashback run --project <folder> -- <executable> [arguments].')
  return { project: resolve(args[2]), executable: args[4], args: args.slice(5) }
}
