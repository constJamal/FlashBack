import { createHash, randomBytes } from 'node:crypto'
import { lstat, mkdir, open, readFile, realpath, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { rejectWindowsReparsePoints } from '../../../../packages/core/src/restore/windows-attributes'

export const CODEX_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop', 'SessionEnd'] as const
type Config = { hooks?: Record<string, unknown>; [key: string]: unknown }
export type AgentSource = 'codex' | 'claude'
/** Claude can run Windows hooks through a POSIX shell. */
export function hookExecutable(source: AgentSource, powershell: string) {
  return source === 'claude' ? powershell.replaceAll('\\', '/') : powershell
}
export type HookPlan = { before: Buffer | null; after: Buffer; digest: string; command: string; source: AgentSource }
const digest = (bytes: Buffer | null) => createHash('sha256').update(bytes === null ? 'missing' : 'present:').update(bytes ?? '').digest('hex')

async function configPath(project: string, source: AgentSource) {
  const root = await realpath(project), dir = join(root, source === 'codex' ? '.codex' : '.claude')
  try {
    const info = await lstat(dir)
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Unsupported hook directory')
    await rejectWindowsReparsePoints([root, dir])
  } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e }
  const path = join(dir, source === 'codex' ? 'hooks.json' : 'settings.local.json')
  try {
    const info = await lstat(path)
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > 1024 * 1024) throw new Error('Unsupported hook file')
    await rejectWindowsReparsePoints([path])
  } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e }
  return { dir, path }
}
async function current(path: string): Promise<Buffer | null> {
  try { return await readFile(path) } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e }
}
export async function planCodexHooks(project: string, command: string, disconnect = false, source: AgentSource = 'codex', previousCommand?: string): Promise<HookPlan> {
  const { path } = await configPath(project, source)
  const before = await current(path)
  const config: Config = before ? JSON.parse(before.toString('utf8').replace(/^\uFEFF/, '')) : {}
  if (!config || typeof config !== 'object' || Array.isArray(config) ||
    config.hooks !== undefined && (!config.hooks || typeof config.hooks !== 'object' || Array.isArray(config.hooks))) throw new Error('Unsupported hook configuration')
  const hooks = config.hooks ?? {}
  for (const name of CODEX_EVENTS) {
    const groups = hooks[name] ?? []
    if (!Array.isArray(groups) || groups.some(g => !g || typeof g !== 'object' || !Array.isArray(g.hooks))) throw new Error('Unsupported hook configuration')
    const cleaned = groups.map(g => ({ ...g, hooks: g.hooks.filter((h: any) => !(h?.type === 'command' &&
      [command, previousCommand].filter(Boolean).includes(h.command) && (!h.commandWindows || h.commandWindows === h.command))) }))
      .filter((g, i) => g.hooks.length || groups[i].hooks.length === 0)
    if (!disconnect) cleaned.push({ ...(source === 'codex' || name === 'PreToolUse' || name === 'PostToolUse' ? { matcher: '*' } : {}),
      hooks: [{ type: 'command', command, ...(source === 'codex' ? { commandWindows: command } : {}), timeout: 30, statusMessage: 'Saving Flashback checkpoint' }] })
    if (cleaned.length) hooks[name] = cleaned
    else delete hooks[name]
  }
  config.hooks = hooks
  const after = Buffer.from(JSON.stringify(config, null, 2) + '\n')
  return { before, after, digest: digest(before), command, source }
}
/** Caller must obtain confirmation and save an encrypted backup before calling. */
export async function applyCodexHooks(project: string, plan: HookPlan) {
  const { dir, path } = await configPath(project, plan.source)
  if (digest(await current(path)) !== plan.digest) throw new Error('Hook settings changed. Preview again.')
  await mkdir(dir, { recursive: true })
  await configPath(project, plan.source)
  const temp = join(dir, '.flashback-' + randomBytes(16).toString('hex') + '.tmp')
  try {
    const file = await open(temp, 'wx', 0o600)
    try { await file.writeFile(plan.after); await file.sync() } finally { await file.close() }
    if (digest(await current(path)) !== plan.digest) throw new Error('Hook settings changed. Preview again.')
    await rename(temp, path)
  } finally { await unlink(temp).catch(() => {}) }
}
