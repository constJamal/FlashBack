import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const surface = process.argv[2]
if (!['cursor','antigravity-app','antigravity-ide','antigravity-cli'].includes(surface ?? '')) {
  console.error('Usage: node scripts/create-agent-probe.mjs cursor|antigravity-app|antigravity-ide|antigravity-cli')
  process.exit(1)
}
const root = mkdtempSync(join(tmpdir(),'flashback-agent-probe-'))
const probe = join(root,'.flashback-probe')
mkdirSync(probe,{ mode: 0o700 })
copyFileSync(fileURLToPath(new URL('./agent-probe.mjs',import.meta.url)),join(probe,'probe.mjs'))
writeFileSync(join(probe,'probe-salt'),randomBytes(32),{ mode: 0o600 })
writeFileSync(join(root,'sample.txt'),'before\n')
const events = surface === 'cursor'
  ? ['postToolUse','postToolUseFailure','afterFileEdit','afterShellExecution','stop']
  : ['SessionStart','PreInvocation','PostInvocation','PreToolUse','PostToolUse','Stop']
const quote = s => '"' + s.replaceAll('"','') + '"'
const command = event => 'node ' + quote(join(probe,'probe.mjs')) + ' ' +
  surface + ' ' + event + ' ' + quote(probe)
const dir = join(root,surface === 'cursor' ? '.cursor' : '.agents')
mkdirSync(dir)
const config = surface === 'cursor'
  ? { version: 1, hooks: Object.fromEntries(events.map(e => [e,[{ command: command(e), timeout: 10 }]])) }
  : { 'flashback-probe': Object.fromEntries(events.map(e => [e,[{ ...(e.endsWith('ToolUse') ? {matcher: '.*'} : {}),
      hooks: [{ type: 'command', command: command(e), timeout: 10 }] }]])) }
writeFileSync(join(dir,'hooks.json'),JSON.stringify(config,null,2)+'\n')
console.log('Disposable workspace: '+resolve(root))
console.log('Review the hook config before opening the workspace. Sanitized events: '+join(probe,'events.jsonl'))
