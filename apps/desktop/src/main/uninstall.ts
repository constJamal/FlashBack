import { app, dialog } from 'electron'
import { lstat, readdir, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { AgentConnection, savedAgentSource } from './agent-connection'
import { listSavedProjects } from './history-service'
import { projectVault } from './vault-location'

async function rejectLinks(root: string): Promise<void> {
  const info = await lstat(root)
  if (info.isSymbolicLink()) throw new Error('Linked storage cannot be removed.')
  if (info.isDirectory()) for (const name of await readdir(root)) await rejectLinks(join(root, name))
  else if (!info.isFile() || info.nlink > 1) throw new Error('Unsupported storage cannot be removed.')
}

/** Invoked only by the installed uninstaller, while holding the app instance lock. */
export async function uninstallMaintenance(profile: string, vault: string, helper: string, broker: string, hookSource: string, keepHistory = false) {
  try {
    const projects = await listSavedProjects(profile)
    const plans: Array<{ agent: AgentConnection; project: string; store: string; plan: Awaited<ReturnType<AgentConnection['plan']>> }> = []
    for (const saved of projects) {
      const target = await projectVault(saved.path, vault)
      const source = await savedAgentSource(target.store)
      if (!source) continue
      const agent = new AgentConnection({ profile, helper, broker, hookSource, source })
      plans.push({ agent, ...target, plan: await agent.plan(target.project, target.store, true) })
    }
    const choice = keepHistory ? { response: 0 } : await dialog.showMessageBox({ type: 'warning', title: 'Uninstall Flashback',
      message: 'Remove Flashback hooks and choose what happens to history?',
      detail: 'Only Flashback’s recorded hooks will be removed. History is kept by default.\n' + plans.map(p => p.project).join('\n'),
      buttons: ['Keep history and uninstall', 'Cancel', 'Delete history…'], defaultId: 0, cancelId: 1, noLink: true })
    if (choice.response === 1) return false
    let deleteHistory = false
    if (choice.response === 2) {
      const confirm = await dialog.showMessageBox({ type: 'warning', title: 'Delete Flashback history?',
        message: 'Permanently delete all encrypted checkpoint history for this Windows user?',
        buttons: ['Cancel', 'Delete history'], defaultId: 0, cancelId: 0, noLink: true })
      if (confirm.response !== 1) return false
      deleteHistory = true
      try {
        await lstat(vault)
        if ((await realpath(vault)).toLowerCase() !== vault.toLowerCase()) throw new Error('Invalid vault')
        await rejectLinks(vault)
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
      const registry = join(profile, 'project-registry')
      try { await rejectLinks(registry) }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    }
    for (const p of plans) await p.agent.disconnect(p.project, p.store, p.plan)
    if (deleteHistory) {
      await rm(vault, { recursive: true, force: true })
      await rm(join(profile, 'project-registry'), { recursive: true, force: true })
    }
    return true
  } catch {
    await dialog.showMessageBox({ type: 'error', title: 'Uninstall stopped',
      message: 'Flashback could not safely remove all hooks or access history. Check project access and try again.' })
    return false
  }
}
