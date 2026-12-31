import { app, BrowserWindow, session } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:net'
import { localUrl, validSelector, type ProtectedCheck, type ReplayAction, type ReplayResult } from '../../../../packages/core/src/protection/checks'

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
export function startLocalApp(command: string, cwd: string): ChildProcess {
  if (!command.trim() || command.length > 2048 || /[\r\n\x00]/.test(command)) throw new Error('Invalid start command')
  // The user explicitly approves this shell command before it is run.
  const child = spawn(command, { cwd, shell: true, windowsHide: true, stdio: 'ignore' })
  child.on('error', () => {})
  return child
}
export async function requireFreePort(address: string) {
  const url = localUrl(address)
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80))
  for (const host of ['127.0.0.1', '::1']) {
    await new Promise<void>((resolve, reject) => {
      const server = createServer()
      server.once('error', (error: NodeJS.ErrnoException) => error.code === 'EADDRNOTAVAIL' ? resolve() : reject(new Error('The local test port is already in use.')))
      server.listen(port, host, () => server.close(() => resolve()))
    })
  }
}
export async function stopLocalApp(child?: ChildProcess) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return
  if (process.platform === 'win32') {
    await new Promise<void>(resolve => {
      const kill = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      const timer = setTimeout(() => { kill.kill(); resolve() }, 5000)
      kill.once('error', () => { clearTimeout(timer); resolve() })
      kill.once('close', () => { clearTimeout(timer); resolve() })
    })
  } else child.kill()
}
export function protectedWindow(origin: string, preload?: string, show = false) {
  const partition = 'flashback-protected-' + randomUUID()
  const isolated = session.fromPartition(partition, { cache: false })
  isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  isolated.setPermissionCheckHandler(() => false)
  isolated.on('will-download', event => event.preventDefault())
  isolated.webRequest.onBeforeRequest((details, callback) => {
    try {
      const url = new URL(details.url)
      const http = url.protocol === 'ws:' || url.protocol === 'wss:' ? url.href.replace(/^ws/, 'http') : url.href
      localUrl(http, origin)
      callback({ cancel: false })
    } catch { callback({ cancel: true }) }
  })
  const testWindow = !app.isPackaged && !!process.env.FLASHBACK_TEST_ROOT
  const window = new BrowserWindow({ width: 1000, height: 720, show: show && !testWindow, title: 'Flashback protected action',
    webPreferences: { session: isolated, ...(preload ? { preload } : {}), sandbox: true, contextIsolation: true,
      nodeIntegration: false, webviewTag: false, webSecurity: true } })
  if (show && testWindow) { window.setSkipTaskbar(true); window.setBounds({ x: -30000, y: -30000, width: 1000, height: 720 }); window.showInactive() }
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-attach-webview', event => event.preventDefault())
  window.webContents.on('will-navigate', (event, url) => { try { localUrl(url, origin) } catch { event.preventDefault() } })
  window.webContents.on('will-redirect', (event, url) => { try { localUrl(url, origin) } catch { event.preventDefault() } })
  return window
}
export function recordAction(value: unknown, actions: ReplayAction[]) {
  if (!value || typeof value !== 'object') return
  const a = value as ReplayAction
  if ((a.kind !== 'click' && a.kind !== 'input') || !validSelector(a.selector)) return
  if (a.kind === 'input' && (typeof a.value !== 'string' || a.value.length > 8192)) return
  const last = actions.at(-1)
  if (a.kind === 'input' && last?.kind === 'input' && last.selector === a.selector) actions[actions.length - 1] = a
  else if (actions.length < 200) actions.push(a.kind === 'click' ? { kind: 'click', selector: a.selector } : { kind: 'input', selector: a.selector, value: a.value })
}
export async function replayLocal(check: ProtectedCheck, cwd: string, signal?: AbortSignal): Promise<ReplayResult> {
  const origin = localUrl(check.url).origin
  if (signal?.aborted) return 'inconclusive'
  try { await requireFreePort(check.url) } catch { return 'inconclusive' }
  const child = startLocalApp(check.start, cwd)
  const window = protectedWindow(origin)
  const contents = window.webContents
  const abort = () => { if (!window.isDestroyed()) window.destroy() }
  signal?.addEventListener('abort', abort, { once: true })
  try {
    let loaded = false
    const until = Date.now() + 30000
    while (Date.now() < until && child.exitCode === null && !signal?.aborted) {
      try { await contents.loadURL(check.url); loaded = true; break } catch { await delay(500) }
    }
    if (!loaded) return 'build-failed'
    for (const action of check.actions) {
      if (signal?.aborted) return 'inconclusive'
      if (action.kind === 'navigate') { await contents.loadURL(localUrl(action.url, origin).href); continue }
      if (!validSelector(action.selector)) return 'inconclusive'
      const script = action.kind === 'click'
        ? `(() => { const e = document.querySelector(${JSON.stringify(action.selector)}); if (!e) return false; e.click(); return true })()`
        : `(() => { const e = document.querySelector(${JSON.stringify(action.selector)}); if (!e || !('value' in e)) return false;
          const p = e instanceof HTMLInputElement ? HTMLInputElement.prototype : e instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLSelectElement.prototype;
          Object.getOwnPropertyDescriptor(p, 'value').set.call(e, ${JSON.stringify(action.value)});
          e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return true })()`
      let found: unknown = false
      const deadline = Date.now() + 5000
      while (Date.now() < deadline && !signal?.aborted) {
        try { localUrl(contents.getURL(), origin); found = await contents.executeJavaScriptInIsolatedWorld(1001, [{ code: script }]); if (found) break } catch { /* Navigation may still be loading. */ }
        await delay(200)
      }
      if (!found) return 'failed'
      await delay(250)
    }
    const deadline = Date.now() + 5000
    while (Date.now() < deadline && !signal?.aborted) {
      try {
        localUrl(contents.getURL(), origin)
        const result = await contents.executeJavaScriptInIsolatedWorld(1001, [{ code:
          `(() => { const e = document.querySelector(${JSON.stringify(check.success.selector)}); return !!e && e.getClientRects().length > 0 && ${check.success.text === undefined ? 'true' : `(e.textContent || '').trim().includes(${JSON.stringify(check.success.text)})`} })()` }])
        if (result) return 'passed'
      } catch { /* Wait for a local navigation to finish. */ }
      await delay(200)
    }
    return 'failed'
  } catch { return 'inconclusive' }
  finally { signal?.removeEventListener('abort', abort); if (!window.isDestroyed()) window.destroy(); await stopLocalApp(child) }
}
