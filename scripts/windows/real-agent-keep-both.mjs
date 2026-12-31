import { _electron as electron, expect } from '@playwright/test'
import { mkdtemp, mkdir, writeFile, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { createServer } from 'node:net'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import assert from 'node:assert/strict'

// Explicit opt-in: this invokes signed-in Claude Code and uses its included
// allowance. It never runs in CI. No API key or model fixture is supplied.
if (process.platform !== 'win32' || process.env.GITHUB_ACTIONS ||
    !process.argv.includes('--run-signed-in')) {
  throw new Error('Run explicitly on Windows with --run-signed-in.')
}
const execute = promisify(execFile)
const useCodex = process.argv.includes('--codex')
const env = Object.fromEntries(Object.entries(process.env).filter(([key, value]) =>
  value !== undefined && !/^(OPENAI_|ANTHROPIC_|AZURE_OPENAI_|CLAUDE_|ELECTRON_RUN_AS_NODE)/i.test(key) &&
  (!/^CODEX_/i.test(key) || key.toUpperCase() === 'CODEX_HOME') &&
  !/(?:_TOKEN|_SECRET|_PASSWORD|_API_KEY)$/i.test(key)))
const location = await execute('where.exe', [useCodex ? 'codex' : 'claude'])
const agentExecutable = location.stdout.split(/\r?\n/)[0]
const auth = await execute(agentExecutable, useCodex ? ['login', 'status'] : ['auth', 'status'], { env, timeout: 15000 })
if (useCodex) {
  assert(/logged in using chatgpt/i.test(auth.stdout + auth.stderr), 'ChatGPT sign-in is required.')
} else {
  const authStatus = JSON.parse(auth.stdout)
  assert(authStatus.loggedIn && authStatus.authMethod === 'claude.ai' && authStatus.apiKeySource === 'none',
    'A subscription login with no API key is required. Sign in with /login before retrying.')
}
const root = await realpath(await mkdtemp(join(tmpdir(), 'flashback-live-')))
// Keep the disposable workspace outside the checkout and Windows' protected
// Documents and temporary folders.
const project = await realpath(await mkdtemp(join(dirname(process.cwd()), 'flashback-live-project-')))
const profile = join(root, 'runtime')
let app
const portProbe = createServer()
await new Promise(r => portProbe.listen(0, '127.0.0.1', r))
const port = portProbe.address().port
await new Promise(r => portProbe.close(r))
const file = join(project, 'server.cjs')
const html = '<button onclick="document.querySelector(\'main\').textContent=oldResult">Log in</button>' +
  '<button onclick="document.querySelector(\'aside\').textContent=feature">New action</button><main></main><aside></aside>'
const source = [
  "const oldResult = 'Welcome';", '// independent feature', "const feature = 'Old feature';",
  'const html = ' + JSON.stringify(html),
  "require('node:http').createServer((req,res)=>{res.setHeader('Content-Type','text/html');res.end('<script>const oldResult='+JSON.stringify(oldResult)+';const feature='+JSON.stringify(feature)+'</script>'+html)}).listen(" + port + ",'127.0.0.1')"
].join('\n')
async function openApp() {
  app = await electron.launch({ args: ['.'], env: { ...env, FLASHBACK_TEST_ROOT: profile } })
  await app.evaluate(({ dialog }, { folder, codex }) => {
    globalThis.__flashbackTestDialogs = []
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] })
    // Approve only the known local command and the reviewed fix in this disposable test.
    dialog.showMessageBox = async (...args) => {
      const options = args.at(-1)
      globalThis.__flashbackTestDialogs.push({ title: options.title, matchedFolder: Boolean(options.detail?.includes(folder)) })
      if (options.title === (codex ? 'Connect Codex?' : 'Connect Claude Code?') && options.detail.includes(folder)) return { response: 1, checkboxChecked: false }
      if (options.title === 'Run local test command?' || options.title === 'Confirm Keep Both') return { response: 1, checkboxChecked: false }
      return { response: 0, checkboxChecked: false }
    }
  }, { folder: project, codex: useCodex })
  const page = await app.firstWindow()
  await page.getByRole('button', { name: 'Choose project folder' }).click()
  await page.getByTestId('project-path').waitFor()
  return page
}
async function protect(page, name, button, success) {
  await page.getByLabel('Action name').fill(name)
  await page.getByLabel('Start command').fill('"' + process.execPath + '" server.cjs')
  await page.getByLabel('Local address').fill('http://127.0.0.1:' + port)
  const popup = app.waitForEvent('window')
  await page.getByRole('button', { name: 'Record action' }).click()
  const window = await popup
  await window.getByRole('button', { name: button }).click()
  await window.getByText(success).click({ modifiers: ['Alt'] })
  await expect(page.getByRole('button', { name: 'Protect', exact: true })).toBeEnabled()
  await page.getByRole('button', { name: 'Protect', exact: true }).click()
  await expect(page.getByRole('heading', { name })).toBeVisible({ timeout: 60000 })
}
async function runAgent() {
  // Only Flashback-generated hooks exist in the fresh project. Review their
  // structure before authorizing these sources for this one invocation.
  const hooks = JSON.parse(await readFile(join(project, useCodex ? '.codex' : '.claude', useCodex ? 'hooks.json' : 'settings.local.json'), 'utf8'))
  const groups = Object.values(hooks.hooks).flat()
  const hook = join(profile, 'profile', 'agent-hook-v2.ps1')
  const expectedPrefix = "& '" + hook.replaceAll("'", "''") + "' -Mode Forward -Binding '"
  const vaultPrefix = join(profile, 'Flashback', 'vault') + '\\'
  const nativeShell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const shell = useCodex ? nativeShell : nativeShell.replaceAll('\\', '/')
  assert.equal(await readFile(hook, 'utf8'), await readFile('packages/cli/src/agent-hook.ps1', 'utf8'))
  assert(groups.length === 6 && groups.every(g => {
    if (g.hooks.length !== 1 || g.hooks[0].type !== 'command') return false
    const command = g.hooks[0].command
    const prefix = (shell.includes(' ') ? '"' + shell + '"' : shell) + ' -NoLogo -NoProfile -NonInteractive -EncodedCommand '
    if (!command.startsWith(prefix) || (useCodex && g.hooks[0].commandWindows !== command)) return false
    const decoded = Buffer.from(command.slice(prefix.length), 'base64').toString('utf16le')
    return decoded.startsWith(expectedPrefix + vaultPrefix) &&
      /^[a-f0-9]{64}\\agent-binding\.dpapi'$/.test(decoded.slice((expectedPrefix + vaultPrefix).length))
  }))
  const args = useCodex ? ['--no-daemon', '--ask-for-approval', 'never', '--sandbox', 'workspace-write',
    '-c', 'features.code_mode=false', '-c', 'projects.' + JSON.stringify(project) + '.trust_level="trusted"',
    '--cd', project, 'exec', '--ignore-user-config', '--dangerously-bypass-hook-trust',
    '--skip-git-repo-check', '--json',
    "Use the native apply_patch tool to replace the exact lines \"const oldResult = 'Welcome';\" and \"const feature = 'Old feature';\" in server.cjs with \"const oldResult = 'Goodbye';\" and \"const feature = 'New feature';\". Edit only server.cjs."]
    : ['--print', '--setting-sources', 'local', '--no-session-persistence',
    '--permission-mode', 'dontAsk', '--tools', 'Read,Edit', '--allowedTools', 'Read,Edit',
    '--output-format', 'json', '--model', 'sonnet',
    "Read server.cjs, then use Edit to replace 'Welcome' assigned to oldResult with 'Goodbye' and 'Old feature' assigned to feature with 'New feature'. Edit only that file."]
  await new Promise((resolveDone, reject) => {
    let output = ''
    const child = spawn(agentExecutable, args, { env, cwd: project, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => {
      if (output.length < 256000) output += chunk.toString()
    })
    const timer = setTimeout(() => {
      const killer = spawn(join(process.env.SystemRoot, 'System32', 'taskkill.exe'),
        ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      killer.on('error', () => {})
      reject(new Error('Signed-in agent timed out.'))
    }, 150000)
    child.once('error', e => { clearTimeout(timer); reject(e) })
    child.once('close', code => {
      clearTimeout(timer)
      const categories = [
        ['sandbox', /sandbox.{0,100}(?:error|failed|blocked|read.only)|writing is blocked/i],
        ['hook', /hook.{0,100}(?:error|failed|untrusted|timeout)/i],
        ['authentication', /unauthorized|authentication failed|not logged in|401/i],
        ['usage-limit', /usage limit|rate limit|quota|credits/i],
        ['access', /access is denied|permission denied|blocked by policy/i]
      ].filter(([, pattern]) => pattern.test(output)).map(([name]) => name)
      const events = output.split(/\r?\n/).flatMap(line => {
        try { const e = JSON.parse(line); return typeof e.type === 'string' ? [e.type] : [] } catch { return [] }
      })
      const items = output.split(/\r?\n/).flatMap(line => {
        try { const e = JSON.parse(line); return e.item?.type ? [e.item.type + ':' + (e.item.status ?? 'observed')] : [] } catch { return [] }
      })
      const reason = ['401', 'unauthorized', 'authentication failed', 'not logged in', 'invalid model',
        'model is not supported', 'usage limit', 'rate limit', 'sandbox', 'permission denied',
        'access is denied', 'blocked by policy', 'failed to connect', 'reconnecting'].filter(s => output.toLowerCase().includes(s))
      let resultType
      try {
        const result = JSON.parse(output)
        resultType = { subtype: result.subtype, isError: result.is_error,
          errorSignals: ['credit balance', 'billing', 'not logged in', 'authentication', 'model', 'permission',
            'connection', 'network', 'limit', 'invalid', 'error'].filter(s => JSON.stringify(result).toLowerCase().includes(s)) }
      } catch { /* Output may include startup errors outside JSON. */ }
      console.log(JSON.stringify({ agentExit: code, eventTypes: [...new Set(events)],
        itemTypes: [...new Set(items)], diagnosticCategories: categories, reason, resultType }))
      code === 0 ? resolveDone() : reject(new Error('Signed-in agent exited unsuccessfully.'))
    })
  })
}
try {
  await mkdir(profile); await writeFile(file, source)
  let page = await openApp()
  const availability = await page.evaluate(() => window.flashback.agentState())
  console.log(JSON.stringify({ claudeAvailable: Boolean(availability.claudeAvailable) }))
  if (!useCodex) assert(availability.claudeAvailable, 'Flashback did not detect the supported Claude Code executable.')
  await page.getByRole('button', { name: useCodex ? 'Connect' : 'Connect Claude Code', exact: true }).click()
  try {
    await Promise.race([
      page.getByText(useCodex ? 'Codex · waiting' : 'Claude Code · waiting').waitFor({ timeout: 60000 }),
      page.getByRole('alert').first().waitFor({ timeout: 60000 }).then(() => { throw new Error('Connection failed.') })
    ])
  } catch (error) {
    const state = await page.evaluate(() => window.flashback.agentState())
    const messages = await page.getByRole('alert').allTextContents()
    const dialogs = await app.evaluate(() => globalThis.__flashbackTestDialogs)
    console.log(JSON.stringify({ connectionState: state.state, supportedVersion: Boolean(state.version),
      errorVisible: messages.length > 0, messages: messages.map(m => m
        .replace(/[A-Za-z]:[\\/][^\r\n"']*/g, '<path>')
        .replace(/[A-Za-z0-9_+/=-]{32,}/g, '<redacted>').slice(0, 300)),
      errorCategory: messages.some(m => m.includes('disposable project')) ? 'source-folder' :
        messages.some(m => m.includes('Could not update agent capture')) ? 'connection-start' :
        messages.some(m => m.includes('Storage recovery')) ? 'storage-recovery' : 'other', dialogs }))
    throw error
  }
  if (process.argv.includes('--connect-only')) {
    console.log(JSON.stringify({ connectionVerified: true, agent: useCodex ? 'Codex' : 'Claude Code' }))
  } else {
  await page.getByRole('button', { name: 'Keep this working' }).click()
  await protect(page, 'Login', 'Log in', 'Welcome')
  await runAgent()
  const broken = await readFile(file, 'utf8')
  const changedLogin = /const\s+oldResult\s*=\s*['"]Goodbye['"]/.test(broken)
  const changedFeature = /const\s+feature\s*=\s*['"]New feature['"]/.test(broken)
  console.log(JSON.stringify({ changedLogin, changedFeature, fileChanged: broken !== source }))
  assert(changedLogin && changedFeature, 'Agent did not make the requested edits.')
  await expect(page.getByText('failed · turn')).toBeVisible({ timeout: 60000 })
  await protect(page, 'New feature', 'New action', 'New feature')
  await page.getByRole('button', { name: 'Fix · Keep Both' }).click()
  await expect(page.getByRole('region', { name: 'Keep Both preview' })).toBeVisible({ timeout: 130000 })
  await page.getByRole('button', { name: 'Confirm fix' }).click()
  await expect(page.getByText('Passed your 2 checks. Undo is available in History.')).toBeVisible({ timeout: 90000 })
  const fixed = await readFile(file, 'utf8')
  assert(/const\s+oldResult\s*=\s*['"]Welcome['"]/.test(fixed) && /const\s+feature\s*=\s*['"]New feature['"]/.test(fixed))
  await page.getByRole('button', { name: 'Preview undo fix' }).click()
  await page.getByRole('button', { name: 'Confirm undo' }).click()
  await expect.poll(() => readFile(file, 'utf8'), { timeout: 250000 }).toBe(broken)
  await app.close(); app = undefined
  page = await openApp()
  await page.getByRole('button', { name: 'Keep this working' }).click()
  await expect(page.getByRole('heading', { name: 'Login' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'New feature' })).toBeVisible()
  assert.equal(await readFile(file, 'utf8'), broken)
  console.log(JSON.stringify({ agent: useCodex ? 'signed-in Codex' : 'signed-in Claude Code', realEdit: true, attributed: true,
    keepBoth: true, checks: 2, undo: true, restart: true,
    hookTrust: useCodex ? 'reviewed generated hooks, one-invocation override' : 'reviewed generated project hooks' }))
  }
} finally {
  await app?.close().catch(() => {})
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  await rm(project, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
}
