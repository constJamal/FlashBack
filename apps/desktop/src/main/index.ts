import { windowsRestoreState, windowsPreviewRestore, windowsConfirmRestore, windowsPreviewUndo, windowsConfirmUndo, windowsRecoverRestore } from './key-service'
import { windowsPreviewSelective, windowsConfirmSelective } from './key-service'
import { randomUUID } from 'node:crypto'
import type { Resolution, SelectivePlan } from '../../../../packages/core/src/selective/preview'
import { validRestorePath } from '../../../../packages/core/src/restore/paths'
import type { RestoreSelection, RestorePreview } from '../../../../packages/core/src/restore/preview'
import type { UndoPreview } from '../../../../packages/core/src/restore/undo'
import { app, BrowserWindow, dialog, ipcMain, session, shell, type IpcMainInvokeEvent } from 'electron'
import { join, dirname, basename } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chooseProject } from './project-dialog'
import { isTrustedSender } from './security'
import { runDiagnostics, stopDiagnostics } from './diagnostics'
import { createWindowsCheckpoint, getCleanupPreview, getRetention, listWindowsCheckpoints, pinWindowsCheckpoint, recoverVault, runConfirmedCleanup, setRetention, storageQueue, storageUsage, getStoragePolicy, setStoragePolicy } from './key-service'
import { validatePolicy } from '../../../../packages/core/src/storage/storage-policy'
import { estimateStorage } from '../../../../packages/core/src/capture/estimate'
import { projectVault } from './vault-location'
import { applicationPaths } from './profile'
import { mkdirSync } from 'node:fs'
import { realpath, lstat, mkdir, writeFile } from 'node:fs/promises'
import { isAbsolute, relative, sep } from 'node:path'
import { AgentConnection, savedAgentSource } from './agent-connection'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { minimalEnvironment } from '../../../../packages/cli/src/environment'
import { listSavedProjects, registerProject, loadTimeline, loadTree, loadDiff } from './history-service'
import { validCheckpointId } from '../../../../packages/core/src/history/tree'
import { validDiffRequest } from '../../../../packages/core/src/history/diff'
import { validBranchName } from '../../../../packages/core/src/history/branches'
import { renameWindowsBranch } from './key-service'
import type { AgentSource } from './hook-config'
import brokerPath from './pipe-broker.ps1?asset'
import agentHookSource from '../../../../packages/cli/src/agent-hook.ps1?raw'
import { ProtectionService } from './protection-service'
import { startControlServer } from './control-server'
import { probeFailure } from './test-diagnostics'
import { agentVersion } from './agent-compatibility'
import { testedVersions } from './agent-compatibility'
import { FileWatchConnection } from './file-watch-connection'
import { checkRelease, readReleaseRepository, saveReleaseRepository } from './releases'
import { uninstallMaintenance } from './uninstall'
import { validRepository } from '../../../../packages/core/src/release/updates'
import { windowsMemory } from './memory-service'
import { observedCommits } from './git-observation'
import { validMemoryNotes } from '../../../../packages/core/src/memory/project-memory'

declare const __FLASHBACK_COMMIT__: string

const here = dirname(fileURLToPath(import.meta.url))
const rendererFile = join(here, '../renderer/index.html')
const appUrl = !app.isPackaged && process.env.ELECTRON_RENDERER_URL
  ? new URL(process.env.ELECTRON_RENDERER_URL).href
  : pathToFileURL(rendererFile).href

function authorize(event: IpcMainInvokeEvent, args: unknown[], expected = 0) {
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!window || !isTrustedSender(event.senderFrame?.url ?? '', appUrl, event.senderFrame === event.sender.mainFrame) || args.length !== expected) {
    throw new Error('Request denied')
  }
  return window
}

function createWindow() {
  const window = new BrowserWindow({
    title: 'Flashback', width: 1280, height: 840, minWidth: 960, minHeight: 640,
    ...(app.isPackaged ? { icon: join(app.getAppPath(), 'flashback.ico') } : {}),
    backgroundColor: '#fafaf9', autoHideMenuBar: true, show: false,
    webPreferences: {
      preload: join(here, '../preload/index.cjs'),
      contextIsolation: true, sandbox: true, nodeIntegration: false,
      webviewTag: false, webSecurity: true
    }
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', event => event.preventDefault())
  window.webContents.on('will-redirect', event => event.preventDefault())
  window.webContents.on('will-attach-webview', event => event.preventDefault())
  window.once('ready-to-show', () => {
    if (!app.isPackaged && process.env.FLASHBACK_TEST_ROOT) {
      window.setSkipTaskbar(true)
      window.setBounds({ x: -30000, y: -30000, width: 1200, height: 850 })
      window.showInactive()
    } else window.show()
  })
  void window.loadURL(appUrl)
}

const localAppData = process.env.LOCALAPPDATA
if (!localAppData) throw new Error('Local app data unavailable')
const paths = applicationPaths(app.isPackaged, app.getPath('appData'), localAppData, process.env.FLASHBACK_TEST_ROOT)
mkdirSync(paths.profile, { recursive: true })
app.setPath('userData', paths.profile)
const singleInstance = app.requestSingleInstanceLock()
if (!singleInstance) app.exit(process.argv.some(arg => arg === '--maintenance-uninstall' || arg === '--maintenance-ready') ? 2 : 0)
else app.on('second-instance', () => {
  const window = BrowserWindow.getAllWindows()[0]
  if (window) { if (window.isMinimized()) window.restore(); window.show(); window.focus() }
})

if (singleInstance) app.whenReady().then(async () => {
  if (process.argv.includes('--maintenance-ready')) { app.exit(0); return }
  if (process.argv.includes('--maintenance-uninstall')) {
    void uninstallMaintenance(paths.profile, paths.vault, join(here, 'hook-helper.js'), brokerPath, agentHookSource, process.argv.includes('--keep-history'))
      .then(ok => app.exit(ok ? 0 : 2), () => app.exit(2))
    return
  }
  const protection = new ProtectionService(join(here, '../preload/protect-preload.cjs'))
  stopProtection = () => protection.shutdown()
  ipcMain.on('flashback-protect:record', (event, value) => protection.receive(event, value))
  const createAgent = (source: AgentSource) => new AgentConnection({ profile: paths.profile, helper: join(here, 'hook-helper.js'), broker: brokerPath, hookSource: agentHookSource, source,
    onTurnEnded: (target, turn) => { void protection.afterTurn(target, turn) } })
  let agent = createAgent('codex')
  const claudeSupport = (async () => {
    try {
      const run = promisify(execFile), options = { windowsHide: true, timeout: 5000, env: minimalEnvironment() }
      const found = (await run('where.exe', ['claude'], options)).stdout.split(/\r?\n/)[0].trim()
      if (!found.toLowerCase().endsWith('.exe')) return false
      return /^2\.1\.104\b/.test((await run(found, ['--version'], options)).stdout.trim())
    } catch { return false }
  })()
  const fileWatch = new FileWatchConnection()
  const versions = { codex: agentVersion('codex'), claude: agentVersion('claude') }
  const agentView = async (store: string) => {
    const view = await agent.view(store), version = await versions[agent.source]
    const protection = !version || view.state === 'incomplete' || view.state === 'paused' ? 'incomplete' as const
      : agent.hasVerifiedTurn ? 'verified' as const : 'waiting' as const
    return { ...view, claudeAvailable: await claudeSupport, watching: fileWatch.active, version, protection }
  }
  stopAgent = async () => { memoryStopped = true; clearInterval(memoryTimer); await fileWatch.stop().catch(() => {}); await agent.stop() }
  let selected: { project: string; store: string } | undefined
  let restorePreview: { token: string; project: string; kind: 'restore' | 'undo' | 'redo'; selection?: RestoreSelection; preview: RestorePreview | UndoPreview } | undefined
  let selectivePreview: { token: string; project: string; plan: SelectivePlan; resolutions: Resolution[] } | undefined
  const vault = paths.vault
  const recovered = recoverVault(vault).then(() => true, () => false)
  let memoryBusy = false, memoryStopped = false, memorySignature = ''
  const refreshMemory = async () => {
    const current = selected
    if (!current || memoryBusy || memoryStopped || !await recovered) return
    memoryBusy = true
    try {
      const stats = await Promise.all(['index/index.enc', 'agent-history.enc', 'restore.enc'].map(async file => {
        try { const s = await lstat(join(current.store, file)); return s.mtimeMs + ':' + s.size }
        catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return ''; throw e }
      }))
      const heads = await observedCommits(current.project), commit = heads[0] ?? null
      if (memoryStopped || selected !== current) return
      const signature = JSON.stringify([current.store, ...stats, commit])
      if (signature !== memorySignature) {
        await windowsMemory(current.store, commit, undefined, undefined, heads)
        memorySignature = signature
      }
    } catch { /* Opening Memory reports errors without interrupting capture. */ }
    finally { memoryBusy = false }
  }
  const memoryTimer = setInterval(() => { void refreshMemory() }, 15000)
  memoryTimer.unref()
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  session.defaultSession.setPermissionCheckHandler(() => false)
  const activateProject = async (project: { path: string; name: string }) => {
    await protection.cancel()
    protection.cancelPreview()
    const next = await projectVault(project.path, vault)
    await registerProject(paths.profile, next.project, project.name)
    await fileWatch.stop()
    await agent.stop()
    selected = next; restorePreview = undefined
    memorySignature = ''
    void refreshMemory()
    try {
      const source = await savedAgentSource(next.store)
      agent = createAgent(source ?? 'codex')
      if (source) {
        if (await recovered && (source !== 'claude' || await claudeSupport)) {
          if (!await agent.resume(next.project, next.store)) agent.markPaused()
        } else agent.markPaused()
      }
    } catch { agent.markPaused() }
    return { path: next.project, name: project.name }
  }
  ipcMain.handle('flashback:saved-projects', async (event, ...args) => {
    authorize(event, args)
    try { return await listSavedProjects(paths.profile) } catch { throw new Error('Could not read saved projects.') }
  })
  ipcMain.handle('flashback:open-saved-project', async (event, ...args) => {
    authorize(event, args, 1)
    if (typeof args[0] !== 'string' || !/^[a-f0-9]{64}$/.test(args[0])) throw new Error('Request denied')
    try {
      const project = (await listSavedProjects(paths.profile)).find(p => p.id === args[0])
      if (!project) throw new Error('Unknown project')
      return await activateProject(project)
    } catch { throw new Error('Could not open this saved project. Check folder access.') }
  })
  ipcMain.handle('flashback:timeline', async (event, ...args) => {
    authorize(event, args)
    if (!selected || !await recovered) throw new Error('History unavailable')
    try {
      const current = await projectVault(selected.project, vault)
      return await loadTimeline(join(here, 'history-worker.js'), current.store, current.store.split(/[\\/]/).at(-1)!)
    } catch { throw new Error('Could not read project history.') }
  })
  ipcMain.handle('flashback:memory', async (event, ...args) => {
    authorize(event, args)
    if (!selected || !await recovered) throw new Error('Choose a project first.')
    try { return await windowsMemory(selected.store) }
    catch { throw new Error('Memory could not be opened. Check vault access and recovery status.') }
  })
  ipcMain.handle('flashback:memory-edit', async (event, ...args) => {
    authorize(event, args, 1)
    const input = args[0] as { checkpoint?: unknown; notes?: unknown }
    if (!selected || !await recovered || !input || Object.keys(input).sort().join(',') !== 'checkpoint,notes' ||
      input.checkpoint !== null && !validCheckpointId(input.checkpoint) || !validMemoryNotes(input.notes)) throw new Error('Request denied')
    try { return await windowsMemory(selected.store, undefined, { checkpoint: input.checkpoint as string | null, notes: input.notes }) }
    catch { throw new Error('Memory changed or could not be saved. Reload and try again.') }
  })
  ipcMain.handle('flashback:memory-share', async (event, ...args) => {
    authorize(event, args, 1)
    if (!selected || !await recovered || typeof args[0] !== 'boolean') throw new Error('Request denied')
    try { return await windowsMemory(selected.store, undefined, undefined, args[0]) }
    catch { throw new Error('Could not update memory sharing.') }
  })
  ipcMain.handle('flashback:memory-export', async (event, ...args) => {
    const window = authorize(event, args)
    const current = selected
    if (!current || !await recovered) throw new Error('Choose a project first.')
    const choice = await dialog.showOpenDialog(window, { title: 'Choose a folder for a new Markdown export', properties: ['openDirectory'] })
    if (choice.canceled || !choice.filePaths[0]) return false
    const folder = await realpath(choice.filePaths[0])
    const inside = (parent: string, child: string) => { const r = relative(parent.toLowerCase(), child.toLowerCase()); return !r || (!isAbsolute(r) && r !== '..' && !r.startsWith('..' + sep)) }
    if (inside(current.project, folder) || inside(vault, folder)) throw new Error('Choose a folder outside the project and vault.')
    const confirm = await dialog.showMessageBox(window, { type: 'warning', message: 'Export readable Markdown files?',
      detail: 'These files will be unencrypted and may contain your project notes and file names.', buttons: ['Cancel', 'Export'], defaultId: 0, cancelId: 0 })
    if (confirm.response !== 1 || selected !== current) return false
    try {
      const memory = await windowsMemory(current.store)
      const destination = join(folder, 'Flashback-memory-' + randomUUID())
      await mkdir(destination, { mode: 0o700 })
      for (const [name, content] of Object.entries(memory.documents)) await writeFile(join(destination, name), content, { flag: 'wx', mode: 0o600 })
      return true
    } catch { throw new Error('Export could not finish. Check the destination folder for a partial export.') }
  })
  ipcMain.handle('flashback:historical-tree', async (event, ...args) => {
    authorize(event, args, 1)
    if (!selected || !await recovered || !validCheckpointId(args[0])) throw new Error('Request denied')
    try {
      const current = await projectVault(selected.project, vault)
      return await loadTree(join(here, 'history-worker.js'), current.store, current.store.split(/[\\/]/).at(-1)!, args[0])
    } catch { throw new Error('Could not read this checkpoint tree.') }
  })
  ipcMain.handle('flashback:history-diff', async (event, ...args) => {
    authorize(event, args, 1)
    if (!selected || !await recovered || !validDiffRequest(args[0])) throw new Error('Request denied')
    try {
      const current = await projectVault(selected.project, vault)
      return await loadDiff(join(here, 'history-worker.js'), current.store, current.store.split(/[\\/]/).at(-1)!, current.project, args[0])
    } catch { throw new Error('Could not compare these files.') }
  })
  ipcMain.handle('flashback:rename-branch', async (event, ...args) => {
    authorize(event, args, 2)
    if (!selected || !await recovered || !validCheckpointId(args[0]) || !validBranchName(args[1])) throw new Error('Request denied')
    try {
      const current = await projectVault(selected.project, vault)
      await renameWindowsBranch(current.store, args[0], args[1])
    } catch { throw new Error('Could not rename the branch.') }
  })
  ipcMain.handle('flashback:choose-project', async (event, ...args) => {
    const window = authorize(event, args)
    try {
      const project = await chooseProject(() => dialog.showOpenDialog(window, { title: 'Choose a project folder', properties: ['openDirectory'] }))
      return project ? await activateProject(project) : null
    } catch {
      // Do not leak sensitive filenames or raw filesystem errors into diagnostics.
      throw new Error('Could not open that folder. Check its location and access permissions.')
    }
  })
  ipcMain.handle('flashback:agent-state', async (event, ...args) => {
    authorize(event, args)
    return selected ? agentView(selected.store) : { state: 'disconnected', sessions: [], unknown: [], claudeAvailable: await claudeSupport }
  })
  const controlAgent = async (window: BrowserWindow, operation: unknown, source: unknown) => {
    if (!selected || !['connect', 'pause', 'resume', 'disconnect'].includes(String(operation)) || !['codex', 'claude'].includes(String(source))) throw new Error('Request denied')
    if (!await recovered) throw new Error('Storage recovery needs attention.')
    const target = selected
    if (operation === 'connect' || operation === 'resume') await fileWatch.stop()
    if (operation === 'pause') { await agent.stop(); return agentView(target.store) }
    if (operation === 'resume') {
      if (!await agent.resume(target.project, target.store)) throw new Error('Connection could not be resumed. Check the hook settings.')
      return agentView(target.store)
    }
    if (operation === 'connect') {
      if (source === 'claude' && !await claudeSupport) throw new Error('This Claude Code version has not been verified.')
      const saved = await savedAgentSource(target.store)
      if (saved && saved !== source) throw new Error('Disconnect the current agent first.')
      if (agent.source !== source) { await agent.stop(); agent = createAgent(source as AgentSource) }
    }
    // Never install hooks in this source tree or a folder containing it.
    if (!app.isPackaged) {
      const projectRoot = await realpath(target.project), sourceRoot = await realpath(app.getAppPath())
      const contains = (a: string, b: string) => {
        const rel = relative(a, b)
        return !rel || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep))
      }
      if (contains(projectRoot, sourceRoot) || contains(sourceRoot, projectRoot))
        throw new Error('Use a disposable project outside the Flashback repository.')
    }
    const disconnect = operation === 'disconnect'
    const plan = await agent.plan(target.project, target.store, disconnect)
    const choice = await dialog.showMessageBox(window, {
      type: 'question', title: (disconnect ? 'Disconnect ' : 'Connect ') + (agent.source === 'codex' ? 'Codex?' : 'Claude Code?'),
      message: disconnect ? 'Remove Flashback hooks from this project?' : 'Add Flashback hooks to this project?',
      detail: 'File: ' + join(target.project, agent.source === 'codex' ? '.codex' : '.claude', agent.source === 'codex' ? 'hooks.json' : 'settings.local.json') + '\nEvents: SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, Stop, SessionEnd.\nAn encrypted backup is kept before connecting. Other hooks are preserved. The agent may ask you to trust the hooks.\nCommand: ' + plan.command,
      buttons: ['Cancel', disconnect ? 'Disconnect' : 'Connect'], defaultId: 0, cancelId: 0, noLink: true
    })
    if (choice.response !== 1 || selected !== target) return agentView(target.store)
    try {
      if (disconnect) await agent.disconnect(target.project, target.store, plan)
      else await agent.connect(target.project, target.store, plan)
      return agentView(target.store)
    } catch { throw new Error('Could not update agent capture. Check project access and Windows protection, then try again.') }
  }
  ipcMain.handle('flashback:agent-control', (event, ...args) => controlAgent(authorize(event, args, 2), args[0], args[1]))
  ipcMain.handle('flashback:test-connection', async (event, ...args) => {
    authorize(event, args)
    if (!selected) return { state: 'incomplete', version: null }
    const version = await agentVersion(agent.source)
    const reachable = await agent.testTransport(selected.project, selected.store)
    return { state: !version || !reachable ? 'incomplete' : agent.hasVerifiedTurn ? 'verified' : 'waiting', version, testedVersions }
  })
  ipcMain.handle('flashback:create-checkpoint', async (event, ...args) => {
    authorize(event, args)
    if (!selected) throw new Error('Choose a project folder first.')
    try {
      if (!await recovered) throw new Error('Recovery failed')
      const checked = await projectVault(selected.project, vault)
      const result = await createWindowsCheckpoint(checked.project, checked.store)
      void refreshMemory()
      return result
    } catch {
      throw new Error('Could not save the checkpoint. Check folder access and available disk space, then try again.')
    }
  })
  ipcMain.handle('flashback:list-checkpoints', async (event, ...args) => {
    authorize(event, args)
    if (!selected) throw new Error('Choose a project folder first.')
    try { return await listWindowsCheckpoints((await projectVault(selected.project, vault)).store) }
    catch { throw new Error('Could not read checkpoint history. Check access and your Windows account.') }
  })
  ipcMain.handle('flashback:pin-checkpoint', async (event, ...args) => {
    authorize(event, args, 2)
    const [id, pinned] = args
    if (!selected || typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id) || typeof pinned !== 'boolean') throw new Error('Request denied')
    try { if (!await recovered) throw new Error('Recovery failed'); await pinWindowsCheckpoint((await projectVault(selected.project, vault)).store, id, pinned) }
    catch { throw new Error('Could not update this checkpoint. Check access and try again.') }
  })
  ipcMain.handle('flashback:storage-usage', async (event, ...args) => {
    authorize(event, args)
    if (!selected) throw new Error('Choose a project folder first.')
    try { return await storageUsage(vault, (await projectVault(selected.project, vault)).store) }
    catch { throw new Error('Could not measure storage. Check vault access.') }
  })
  ipcMain.handle('flashback:get-storage-policy', async (event, ...args) => {
    authorize(event, args)
    if (!selected) throw new Error('Choose a project folder first.')
    return getStoragePolicy((await projectVault(selected.project, vault)).store)
  })
  ipcMain.handle('flashback:storage-estimate', async (event, ...args) => {
    authorize(event, args)
    if (!selected || !await recovered) throw new Error('Storage is unavailable.')
    const current = await projectVault(selected.project, vault)
    try { return await estimateStorage(current.project, vault, await getStoragePolicy(current.store)) }
    catch { throw new Error('Could not estimate project storage.') }
  })
  ipcMain.handle('flashback:set-storage-policy', async (event, ...args) => {
    authorize(event, args, 1)
    if (!selected || !await recovered) throw new Error('Storage is unavailable.')
    const target = selected, policy = validatePolicy(args[0])
    await setStoragePolicy((await projectVault(target.project, vault)).store, policy)
    await agent.policyChanged(target.project, policy)
    return policy
  })
  ipcMain.handle('flashback:get-retention', async (event, ...args) => {
    authorize(event, args)
    if (!selected) throw new Error('Choose a project folder first.')
    try { return await getRetention((await projectVault(selected.project, vault)).store) }
    catch { throw new Error('Could not read retention settings.') }
  })
  ipcMain.handle('flashback:set-retention', async (event, ...args) => {
    authorize(event, args, 1)
    const [keep] = args
    if (!selected || !Number.isSafeInteger(keep) || keep < 0 || keep > 100000) throw new Error('Request denied')
    try { if (!await recovered) throw new Error('Recovery failed'); await setRetention((await projectVault(selected.project, vault)).store, keep) }
    catch { throw new Error('Could not save retention settings.') }
  })
  ipcMain.handle('flashback:cleanup-preview', async (event, ...args) => {
    authorize(event, args)
    if (!selected) throw new Error('Choose a project folder first.')
    try { return await getCleanupPreview((await projectVault(selected.project, vault)).store) }
    catch { throw new Error('Could not preview cleanup. Check checkpoint data and access.') }
  })
  ipcMain.handle('flashback:confirm-cleanup', async (event, ...args) => {
    const window = authorize(event, args, 1)
    const [token] = args
    if (!selected || typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) throw new Error('Request denied')
    const target = selected.project
    const choice = await dialog.showMessageBox(window, { type: 'warning', title: 'Delete checkpoints?', message: 'Delete the checkpoints shown in the cleanup preview?', detail: 'Flashback will check the preview again before deleting.', buttons: ['Cancel', 'Delete checkpoints'], defaultId: 0, cancelId: 0, noLink: true })
    if (choice.response !== 1) return { cancelled: true }
    try {
      if (!await recovered) throw new Error('Recovery failed')
      return { cancelled: false, ...await runConfirmedCleanup((await projectVault(target, vault)).store, token) }
    } catch { throw new Error('Cleanup could not finish. Preview again and check storage access.') }
  })
  ipcMain.handle('flashback:protection-state', (event, ...args) => {
    authorize(event, args)
    return protection.view(selected?.store)
  })
  ipcMain.handle('flashback:protection-start', async (event, ...args) => {
    authorize(event, args, 1)
    const target = await checkedSelection()
    try { await protection.start(target, args[0]); return await protection.view(target.store) }
    catch { throw new Error('Could not start the local test. Check the command, address and port.') }
  })
  ipcMain.handle('flashback:protection-save', async (event, ...args) => {
    authorize(event, args)
    const target = await checkedSelection()
    try { await protection.protect(target); return await protection.view(target.store) }
    catch { throw new Error('The baseline did not pass or the project changed. Record the action again with test data.') }
  })
  ipcMain.handle('flashback:protection-cancel', async (event, ...args) => {
    authorize(event, args)
    await protection.cancel()
    return protection.view(selected?.store)
  })
  ipcMain.handle('flashback:protection-remove', async (event, ...args) => {
    const window = authorize(event, args, 1)
    const target = await checkedSelection()
    if (typeof args[0] !== 'string') throw new Error('Request denied')
    const answer = await dialog.showMessageBox(window, { type: 'warning', message: 'Remove this protected action?',
      buttons: ['Cancel', 'Remove'], defaultId: 0, cancelId: 0, noLink: true })
    if (answer.response === 1) await protection.remove(target.store, args[0])
    return protection.view(target.store)
  })
  ipcMain.handle('flashback:keep-search', async (event, ...args) => {
    const window = authorize(event, args, 1)
    const target = await checkedSelection()
    if (typeof args[0] !== 'string' || !/^[a-zA-Z0-9_.:-]{1,128}$/.test(args[0])) throw new Error('Request denied')
    const choice = await dialog.showMessageBox(window, { type: 'warning', title: 'Search temporary copies?',
      message: 'Keep Both will run your protected actions on temporary project copies.',
      detail: 'These copies are not a sandbox. Your app may contact external services. Use test data. No project files will change during the search.',
      buttons: ['Cancel', 'Search copies'], defaultId: 0, cancelId: 0, noLink: true })
    if (choice.response !== 1) return null
    try { return await protection.search(target, args[0]) }
    catch { throw new Error('Could not find a safe fix. No project files were changed. Check that both actions and the turn are verified.') }
  })
  ipcMain.handle('flashback:keep-cancel', (event, ...args) => {
    authorize(event, args); protection.cancelPreview()
  })
  ipcMain.handle('flashback:keep-confirm', async (event, ...args) => {
    const window = authorize(event, args, 1)
    const target = await checkedSelection()
    if (typeof args[0] !== 'string' || !/^[a-f0-9-]{36}$/.test(args[0])) throw new Error('Request denied')
    const choice = await dialog.showMessageBox(window, { type: 'warning', title: 'Confirm Keep Both',
      message: 'Apply the reviewed change?', detail: 'Flashback will save a safety checkpoint before changing project files.',
      buttons: ['Cancel', 'Apply fix'], defaultId: 0, cancelId: 0, noLink: true })
    if (choice.response !== 1) { protection.cancelPreview(); return null }
    try { return await protection.confirm(target, args[0]) }
    catch { throw new Error('The fix could not finish. Check restore recovery and create a new preview.') }
  })
  const checkedSelection = async () => {
    if (!selected) throw new Error('Choose a project folder first.')
    if (!await recovered) throw new Error('Storage recovery needs attention.')
    return projectVault(selected.project, vault)
  }
  let availableRelease: { version: string; url: string } | null = null
  ipcMain.handle('flashback:build-info', (event, ...args) => {
    authorize(event, args)
    return { version: app.getVersion(), commit: __FLASHBACK_COMMIT__ }
  })
  let updateGeneration = 0
  ipcMain.handle('flashback:check-updates', async (event, ...args) => {
    authorize(event, args)
    const generation = ++updateGeneration
    let repo: string | null = null
    try {
      repo = await readReleaseRepository(paths.profile)
      availableRelease = null
      if (!repo) return { state: 'unconfigured', repo: null, version: app.getVersion(), latest: null }
      const result = await checkRelease(repo, app.getVersion())
      if (generation === updateGeneration) availableRelease = result
      return { state: result ? 'available' : 'current', repo, version: app.getVersion(), latest: result?.version ?? null }
    } catch {
      return { state: 'offline', repo, version: app.getVersion(), latest: null }
    }
  })
  ipcMain.handle('flashback:release-repository', async (event, ...args) => {
    authorize(event, args, 1)
    if (!validRepository(args[0])) throw new Error('Enter a public GitHub owner/repository.')
    await saveReleaseRepository(paths.profile, args[0])
    updateGeneration++
    availableRelease = null
  })
  ipcMain.handle('flashback:open-release', async (event, ...args) => {
    authorize(event, args)
    const release = availableRelease
    if (!release) throw new Error('Check for updates first.')
    await storageQueue.run(async () => { await shell.openExternal(release.url) })
  })
  ipcMain.handle('flashback:restore-state', async (event, ...args) => {
    authorize(event, args)
    const current = await checkedSelection()
    try { return await windowsRestoreState(current.store) } catch { throw new Error('Could not read restore history.') }
  })
  ipcMain.handle('flashback:preview-selective', async (event, ...args) => {
    authorize(event, args, 2)
    const [turn, raw] = args
    if (typeof turn !== 'string' || !/^[a-zA-Z0-9_.:-]{1,128}$/.test(turn) || !Array.isArray(raw) || raw.length > 1000 ||
      raw.some(r => !r || typeof r !== 'object' || typeof r.path !== 'string' || !validRestorePath(r.path) ||
        (r.choice !== 'keep' && r.choice !== 'text') || (r.choice === 'text' && (typeof r.text !== 'string' || Buffer.byteLength(r.text) > 256 * 1024))) ||
      JSON.stringify(raw).length > 1024 * 1024) throw new Error('Request denied')
    const current = await checkedSelection()
    selectivePreview = undefined
    try {
      const resolutions = raw as Resolution[]
      const plan = await windowsPreviewSelective(current.project, current.store, turn, resolutions)
      const token = randomUUID()
      selectivePreview = { token, project: current.project, plan, resolutions }
      let remaining = 1024 * 1024
      const rows = plan.rows.map(({ path, state, reason, editable, currentText, proposedText }) => {
        const size = (currentText?.length ?? 0) + (proposedText?.length ?? 0)
        if (size > remaining) return { path, state, reason, editable, currentText: null, proposedText: null }
        remaining -= size
        return { path, state, reason, editable, currentText, proposedText }
      })
      return { token, rows, warning: plan.warning }
    } catch { throw new Error('Selective preview unavailable. Check capture completeness and project access.') }
  })
  ipcMain.handle('flashback:confirm-selective', async (event, ...args) => {
    const window = authorize(event, args, 1)
    const saved = selectivePreview
    if (!saved || args[0] !== saved.token) throw new Error('Create a new preview first.')
    const current = await checkedSelection()
    const count = saved.plan.rows.filter(r => r.state === 'merged').length
    if (current.project !== saved.project || !count || saved.plan.rows.some(r => r.state === 'conflict')) throw new Error('Selective rewind is blocked.')
    const choice = await dialog.showMessageBox(window, { type: 'warning', title: 'Confirm selective rewind',
      message: 'Apply selective rewind?', detail: 'Flashback will save a safety checkpoint before changing ' + count + ' files.',
      buttons: ['Cancel', 'Apply selective rewind'], defaultId: 0, cancelId: 0, noLink: true })
    if (choice.response !== 1) return { state: 'cancelled', completed: [], conflicts: [] }
    if (selectivePreview !== saved || selected?.project !== saved.project) throw new Error('Create a new preview first.')
    selectivePreview = undefined
    let completed = 0
    try {
      return await windowsConfirmSelective(current.project, current.store, saved.plan, saved.resolutions, async point => {
        if (point === 'afterCompleted' && !window.isDestroyed()) window.webContents.send('flashback:restore-progress', { completed: ++completed, total: count })
      })
    } catch { throw new Error('Selective rewind could not start. Files may have changed. Create a new preview.') }
  })
  ipcMain.handle('flashback:preview-restore', async (event, ...args) => {
    authorize(event, args, 1)
    const input = args[0] as { kind?: unknown; checkpoint?: unknown; path?: unknown; id?: unknown; at?: unknown } | null
    let selection: RestoreSelection
    if (input && (input.kind === 'turn' || input.kind === 'session') && typeof input.id === 'string' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(input.id))
      selection = { kind: input.kind, id: input.id }
    else if (input?.kind === 'time' && typeof input.at === 'string' && input.at.length <= 40 && Number.isFinite(Date.parse(input.at)))
      selection = { kind: 'time', at: input.at }
    else if (input && (input.kind === 'file' || input.kind === 'checkpoint') && typeof input.checkpoint === 'string' &&
      /^[a-f0-9-]{36}$/.test(input.checkpoint) && (input.kind !== 'file' || typeof input.path === 'string' && validRestorePath(input.path)))
      selection = input.kind === 'file' ? { kind: 'file', checkpoint: input.checkpoint, path: input.path as string } : { kind: 'checkpoint', checkpoint: input.checkpoint }
    else throw new Error('Request denied')
    const current = await checkedSelection()
    try {
      const preview = await windowsPreviewRestore(current.project, current.store, selection)
      restorePreview = { token: preview.id, project: current.project, kind: 'restore', selection, preview }
      return { token: preview.id, kind: 'restore', operations: preview.operations.map(({ path, action }) => ({ path, action })), warnings: preview.warnings }
    } catch { restorePreview = undefined; throw new Error('Could not preview this checkpoint. Check project access and checkpoint storage.') }
  })
  ipcMain.handle('flashback:preview-undo', async (event, ...args) => {
    authorize(event, args)
    const current = await checkedSelection()
    try {
      const preview = await windowsPreviewUndo(current.project, current.store)
      restorePreview = { token: preview.id, project: current.project, kind: preview.kind, preview }
      return { token: preview.id, kind: preview.kind, operations: preview.operations.map(({ path, action }) => ({ path, action })),
        warnings: preview.conflicts.map(path => ({ path, reason: 'Edited since the restore; kept' })) }
    } catch { restorePreview = undefined; throw new Error('Undo is unavailable. Check restore history and recovery status.') }
  })
  const confirmRestore = async (window: BrowserWindow, token: unknown) => {
    const saved = restorePreview
    if (!saved || typeof token !== 'string' || token !== saved.token) throw new Error('Create a new preview first.')
    const current = await checkedSelection()
    if (current.project !== saved.project) throw new Error('Project changed. Create a new preview.')
    const count = saved.preview.operations.filter(op => op.action !== 'unchanged').length
    if (!count || (saved.kind !== 'restore' && (saved.preview as UndoPreview).conflicts.length)) throw new Error('This operation is blocked.')
    const choice = await dialog.showMessageBox(window, { type: 'warning', title: 'Confirm ' + saved.kind,
      message: 'Apply the ' + saved.kind + ' preview?', detail: 'Flashback will change ' + count + ' files. A safety checkpoint is saved first.\n' +
        saved.preview.operations.filter(op => op.action !== 'unchanged').slice(0, 30).map(op => op.action + ': ' + op.path).join('\n') + (count > 30 ? '\nMore files are in the preview.' : ''),
      buttons: ['Cancel', 'Apply ' + saved.kind], defaultId: 0, cancelId: 0, noLink: true })
    if (choice.response !== 1) return { state: 'cancelled', completed: [], conflicts: [] }
    if (restorePreview !== saved || selected?.project !== saved.project) throw new Error('Create a new preview first.')
    restorePreview = undefined
    let completed = 0
    const boundary = async (point: string) => {
      if (point === 'afterCompleted' && !window.isDestroyed()) window.webContents.send('flashback:restore-progress', { completed: ++completed, total: count })
    }
    try {
      const result = saved.kind === 'restore'
        ? await windowsConfirmRestore(current.project, current.store, saved.selection!, saved.preview as RestorePreview, boundary)
        : await windowsConfirmUndo(current.project, current.store, saved.preview as UndoPreview, boundary)
      if (result.state === 'completed') await windowsMemory(current.store).catch(() => {})
      return result
    } catch { throw new Error('Restore could not start. Files may have changed. Create a new preview.') }
  }
  ipcMain.handle('flashback:confirm-restore', (event, ...args) => confirmRestore(authorize(event, args, 1), args[0]))
  ipcMain.handle('flashback:recover-restore', async (event, ...args) => {
    authorize(event, args)
    const current = await checkedSelection()
    try { return await windowsRecoverRestore(current.project, current.store) }
    catch { throw new Error('Recovery could not finish. Check project access and disk space.') }
  })
  ipcMain.handle('flashback:get-status', (event, ...args) => {
    authorize(event, args)
    return { state: 'not-configured' as const }
  })
  let diagnosticRun: ReturnType<typeof runDiagnostics> | undefined
  ipcMain.handle('flashback:run-diagnostics', (event, ...args) => {
    authorize(event, args)
    if (!diagnosticRun) diagnosticRun = runDiagnostics(join(here, 'diagnostics-worker.js')).finally(() => { diagnosticRun = undefined })
    return diagnosticRun
  })
  const openIndex = process.argv.indexOf('--open-project')
  if (openIndex >= 0) {
    const path = process.argv[openIndex + 1]
    if (!path || !isAbsolute(path) || path.length > 32767) { app.exit(2); return }
    await activateProject({ path, name: basename(path) })
  }
  createWindow()
  const controlWindow = BrowserWindow.getAllWindows()[0]
  const control = !app.isPackaged && process.env.FLASHBACK_TEST_ROOT && !process.env.FLASHBACK_TEST_CONTROL
    ? Promise.resolve(undefined) : startControlServer(paths.profile, brokerPath, agentHookSource, async raw => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Request denied')
    const request = raw as Record<string, unknown>
    if (Object.keys(request).some(k => !['command', 'project', 'source', 'token'].includes(k))) throw new Error('Request denied')
    if (request.command === 'connect') {
      if (typeof request.project !== 'string' || !isAbsolute(request.project) || request.project.length > 32767 ||
        !['codex', 'claude'].includes(String(request.source))) throw new Error('Choose an absolute project path and supported agent.')
      await activateProject({ path: request.project, name: basename(request.project) })
      const state = await controlAgent(controlWindow, 'connect', request.source)
      return { state: state.state, source: state.source }
    }
    if (request.command === 'watch-start') {
      if (typeof request.project !== 'string' || !isAbsolute(request.project) || request.project.length > 32767) throw new Error('Choose a project.')
      const next = await projectVault(request.project, vault)
      const sourceRoot = await realpath(app.getAppPath())
      const contains = (a: string, b: string) => { const r = relative(a, b); return !r || (!isAbsolute(r) && r !== '..' && !r.startsWith('..' + sep)) }
      if (!app.isPackaged && (contains(next.project, sourceRoot) || contains(sourceRoot, next.project))) throw new Error('Use a disposable project outside the repository.')
      if (await savedAgentSource(next.store)) throw new Error('Disconnect the hook agent first.')
      const choice = await dialog.showMessageBox(controlWindow, { type: 'question', message: 'Watch this project for file changes?',
        detail: next.project + '\nChanges will be recorded as Source unknown. Prompts and turns are unavailable.',
        buttons: ['Cancel', 'Start watching'], defaultId: 0, cancelId: 0, noLink: true })
      if (choice.response !== 1) return { watching: false }
      await activateProject({ path: next.project, name: basename(next.project) })
      if (!await recovered) throw new Error('Storage recovery needs attention.')
      await fileWatch.start(next.project, next.store)
      return { watching: true }
    }
    if (request.command === 'watch-stop') { await fileWatch.stop(); return { watching: false } }
    if (request.command === 'disconnect') {
      if (!selected) throw new Error('Choose a project in Flashback first.')
      const state = await controlAgent(controlWindow, 'disconnect', agent.source)
      return { state: state.state, source: state.source }
    }
    if (request.command === 'status') {
      const state = selected ? await agentView(selected.store) : null
      return { project: selected?.project ?? null, state: state?.state ?? 'disconnected', source: state?.source ?? null, watching: fileWatch.active }
    }
    if (request.command === 'history') {
      if (!selected) throw new Error('Choose a project in Flashback first.')
      const state = await agentView(selected.store)
      return { sessions: state.sessions.slice(-10).map(s => ({ id: s.id, turns: s.turns.slice(-10).map(t => ({
        id: t.id, status: t.status, startedAt: t.startedAt, changedFiles: t.changedFiles
      })) })), unknown: state.unknown.length }
    }
    if (request.command === 'undo-preview') {
      const current = await checkedSelection()
      const preview = await windowsPreviewUndo(current.project, current.store)
      restorePreview = { token: preview.id, project: current.project, kind: preview.kind, preview }
      const operations = preview.operations.filter(op => op.action !== 'unchanged').map(({ path, action }) => ({ path, action }))
      if (Buffer.byteLength(JSON.stringify(operations)) > 12000) { restorePreview = undefined; throw new Error('Preview is too large for the CLI. Use the desktop app.') }
      return { token: preview.id, kind: preview.kind, operations, conflicts: preview.conflicts }
    }
    if (request.command === 'undo-confirm') return confirmRestore(controlWindow, request.token)
    throw new Error('Request denied')
  }).catch(error => { probeFailure('control-start', error); return undefined })
  stopControl = async () => { const stop = await control; if (stop) await stop() }
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow() })
}).catch(() => { app.quit() })
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
let shutdownComplete = false
let stopAgent: () => Promise<void> = async () => {}
let stopProtection: () => Promise<void> = async () => {}
let stopControl: () => Promise<void> = async () => {}
app.on('before-quit', event => {
  if (shutdownComplete) return
  event.preventDefault()
  void Promise.all([stopDiagnostics(), stopAgent(), stopProtection(), stopControl()]).then(() => storageQueue.drain()).finally(() => { shutdownComplete = true; app.quit() })
})


