import { BrowserWindow, dialog, type IpcMainEvent } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { ChildProcess } from 'node:child_process'
import { lstat } from 'node:fs/promises'
import { attributeCheck, localUrl, newCheck, readProtection, sameProtectedState, validSelector, verifyCheck, writeProtection,
  type ProtectedCheck, type ReplayAction } from '../../../../packages/core/src/protection/checks'
import { reconcileCapture } from '../../../../packages/core/src/capture/reconcile'
import { CheckpointIndex } from '../../../../packages/core/src/storage/checkpoint-index'
import { readAgentHistory } from '../../../../packages/core/src/agent/history'
import { OperationQueue } from '../../../../packages/core/src/storage/operation-queue'
import { withProtectionKey } from './key-service'
import { protectedWindow, recordAction, replayLocal, requireFreePort, startLocalApp, stopLocalApp } from './protection-browser'
import { withCandidateCopy } from './keep-both-copy'
import { applyKeepBoth, planKeepBoth, searchKeepBoth, type KeepCandidate, type KeepPlan } from '../../../../packages/core/src/protection/keep-both'
import { displayText } from '../../../../packages/core/src/selective/merge'
import { hashBytes } from '../../../../packages/core/src/restore/preview'
import { diffLines, type DiffRow } from '../../../../packages/core/src/history/diff'

type Project = { project: string; store: string }
type Recording = Project & { window: BrowserWindow; child: ChildProcess; name: string; start: string; url: string;
  actions: ReplayAction[]; success?: ProtectedCheck['success'] }
export type ProtectionView = { recording: boolean; selected: boolean; busy: boolean; message: string;
  checks: Array<Pick<ProtectedCheck, 'id' | 'name' | 'last'>> }
export type KeepView = { token: string; wholeTurn: boolean; checks: number; files: Array<{
  path: string; before: { text: string; format: 'text' | 'base64'; hash: string } | null;
  after: { text: string; format: 'text' | 'base64'; hash: string } | null; diff: DiffRow[] | null }> }

export class ProtectionService {
  private queue = new OperationQueue()
  private recording?: Recording
  private busy = false
  private message = ''
  private consent = new Set<string>()
  private lifetime = new AbortController()
  private pending?: { store: string; token: string; plan: KeepPlan; candidate: KeepCandidate; expires: number }
  constructor(private preload: string) {}
  private identity(project: string, command: string) {
    return createHash('sha256').update(project + '\0' + command).digest('hex')
  }
  private async approve(project: string, command: string) {
    const id = this.identity(project, command)
    if (this.consent.has(id)) return true
    const window = BrowserWindow.getAllWindows()[0]
    if (!window) return false
    const answer = await dialog.showMessageBox(window, { type: 'warning', title: 'Run local test command?',
      message: 'Run this command for local protected actions?',
      detail: command + '\n\nReplays perform real actions. Use test data. The command may contact external services even when the test page is local. Flashback will run it again after agent turns while this session is open.',
      buttons: ['Cancel', 'Allow this session'], defaultId: 0, cancelId: 0, noLink: true })
    if (answer.response !== 1) return false
    this.consent.add(id); return true
  }
  async view(store?: string): Promise<ProtectionView> {
    let checks: ProtectionView['checks'] = [], message = this.message
    if (store) try {
      await lstat(join(store, 'protection.enc'))
      checks = await withProtectionKey(store, async key => (await readProtection(store, key)).checks
        .map(({ id, name, last }) => ({ id, name, last })))
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') message = 'Protected actions could not be read. Check Windows account protection.'
    }
    return { recording: Boolean(this.recording), selected: Boolean(this.recording?.success), busy: this.busy, message, checks }
  }
  async start(target: Project, input: unknown) {
    const v = input as { name?: unknown; start?: unknown; url?: unknown }
    if (!v || typeof v.name !== 'string' || !v.name.trim() || v.name.length > 120 ||
      typeof v.start !== 'string' || !v.start.trim() || v.start.length > 2048 || /[\r\n\x00]/.test(v.start) ||
      typeof v.url !== 'string') throw new Error('Enter a name, start command and local address.')
    const url = localUrl(v.url)
    if (this.recording || this.busy) throw new Error('Finish the current recording first.')
    this.busy = true
    let child: ChildProcess | undefined, window: BrowserWindow | undefined
    try {
      if (!await this.approve(target.project, v.start)) return
      await requireFreePort(url.href)
      child = startLocalApp(v.start, target.project)
      window = protectedWindow(url.origin, this.preload, true)
      const deadline = Date.now() + 30000
      let loaded = false
      while (Date.now() < deadline && child.exitCode === null && !window.isDestroyed()) {
        try { await window.loadURL(url.href); loaded = true; break }
        catch { await new Promise(r => setTimeout(r, 500)) }
      }
      if (!loaded) throw new Error('The local app could not start. Check the command and address.')
      this.recording = { ...target, window, child, name: v.name.trim(), start: v.start, url: url.href, actions: [] }
      this.message = 'Perform the action in the test window. Alt-click the visible success message, then return here and press Protect.'
      window.once('closed', () => { if (this.recording?.window === window) void this.cancel() })
    } catch (e) {
      if (window && !window.isDestroyed()) window.destroy()
      await stopLocalApp(child); throw e
    } finally { this.busy = false }
  }
  receive(event: IpcMainEvent, value: unknown) {
    const r = this.recording
    if (!r || event.sender !== r.window.webContents || event.senderFrame !== event.sender.mainFrame) return
    try { localUrl(event.senderFrame.url, localUrl(r.url).origin) } catch { return }
    if (!value || typeof value !== 'object') return
    const v = value as { kind?: string; selector?: string; text?: string }
    if (v.kind === 'success' && validSelector(v.selector) && (v.text === undefined || typeof v.text === 'string' && v.text.length <= 500)) {
      r.success = { selector: v.selector, ...(v.text ? { text: v.text } : {}) }
      this.message = 'Success condition selected. Return to Flashback and press Protect.'
    } else recordAction(value, r.actions)
  }
  private async closeRecording() {
    const r = this.recording
    this.recording = undefined
    if (r) { if (!r.window.isDestroyed()) r.window.destroy(); await stopLocalApp(r.child) }
    return r
  }
  async cancel() { if (await this.closeRecording()) this.message = 'Recording cancelled.' }
  async shutdown() {
    this.lifetime.abort()
    await this.cancel()
    await this.queue.drain()
  }
  private async snapshot(target: Project) {
    return withProtectionKey(target.store, async key => {
      const result = await reconcileCapture(target.project, target.store, key, undefined, true)
      if (!result.verified) throw new Error('Project state could not be verified.')
      const index = await CheckpointIndex.open(join(target.store, 'index'), key)
      const point = (await index.list()).find(c => c.id === result.checkpoint)
      if (!point) throw new Error('Checkpoint unavailable.')
      await index.setPinned(point.id, true)
      return point
    })
  }
  async protect(target: Project) {
    if (this.busy || !this.recording || this.recording.store !== target.store || !this.recording.success)
      throw new Error('Select a success condition first.')
    this.busy = true
    try {
      const r = (await this.closeRecording())!
      const before = await this.snapshot(target)
      const check = newCheck({ name: r.name, start: r.start, url: r.url, actions: r.actions, success: r.success!, verifiedAt: before.id })
      const state = await verifyCheck(check, c => replayLocal(c, target.project))
      const after = await this.snapshot(target)
      if (state !== 'passed' || !sameProtectedState(before, after)) throw new Error('The baseline did not pass on an unchanged project. Record it again with test data.')
      check.verifiedAt = after.id
      await withProtectionKey(target.store, async key => {
        const data = await readProtection(target.store, key)
        data.checks.push(check); await writeProtection(target.store, key, data)
      })
      this.message = 'Protected. Baseline passed.'
    } catch (e) { this.message = 'Baseline could not be protected. Check the local app and record again.'; throw e }
    finally { this.busy = false }
  }
  afterTurn(target: Project, turnId: string) {
    return this.queue.run(async () => {
      if (this.lifetime.signal.aborted) return
      this.busy = true
      try {
        const data = await withProtectionKey(target.store, async key => ({
          protection: await readProtection(target.store, key), history: await readAgentHistory(target.store, key),
          points: await (await CheckpointIndex.open(join(target.store, 'index'), key, true)).list()
        }))
        if (!data.protection.checks.length) return
        const turns = data.history.sessions.flatMap(s => s.turns), turn = turns.find(t => t.id === turnId)
        const overlap = !turn?.endedAt || turns.some(t => t !== turn && Date.parse(t.startedAt) < Date.parse(turn.endedAt!) &&
          (!t.endedAt || Date.parse(t.endedAt) > Date.parse(turn.startedAt)))
        const before = data.points.find(p => p.id === turn?.before), after = data.points.find(p => p.id === turn?.after)
        const current = await this.snapshot(target)
        for (const check of data.protection.checks) {
          const baseline = data.points.find(p => p.id === check.verifiedAt)
          const prior = sameProtectedState(baseline, before) && (!check.last || check.last.state === 'passed') ? 'passed' : undefined
          const allowed = await this.approve(target.project, check.start)
          const state = allowed && sameProtectedState(current, after) ? await verifyCheck(check, c => replayLocal(c, target.project, this.lifetime.signal)) : 'inconclusive'
          if (this.lifetime.signal.aborted) return
          const final = await this.snapshot(target)
          const stable = sameProtectedState(current, final) && sameProtectedState(current, after)
          const result = stable ? state : 'inconclusive'
          check.last = { turn: turnId, state: result, attribution: attributeCheck(prior, result, turn?.status === 'complete' && stable, overlap) }
          if (result === 'passed') check.verifiedAt = final.id
        }
        await withProtectionKey(target.store, key => writeProtection(target.store, key, data.protection))
        this.message = 'Protected actions checked.'
      } catch { this.message = 'Protection check was inconclusive. Check access and local app settings.' }
      finally { this.busy = false }
    })
  }
  async remove(store: string, id: string) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid protected action.')
    await withProtectionKey(store, async key => {
      const data = await readProtection(store, key)
      data.checks = data.checks.filter(c => c.id !== id)
      await writeProtection(store, key, data)
    })
  }
  async search(target: Project, turn: string): Promise<KeepView | null> {
    if (this.busy || this.lifetime.signal.aborted || !/^[a-zA-Z0-9_.:-]{1,128}$/.test(turn)) throw new Error('Search unavailable.')
    this.busy = true; this.pending = undefined
    try {
      const { plan, checks } = await withProtectionKey(target.store, async key => ({
        plan: await planKeepBoth(target.project, target.store, key, turn), checks: (await readProtection(target.store, key)).checks
      }))
      if (checks.length < 2 || !checks.some(c => c.last?.turn === turn && c.last.state === 'failed' && c.last.attribution === 'turn'))
        throw new Error('Protect both actions and identify a verified failing turn first.')
      for (const c of checks) if (!await this.approve(target.project, c.start)) throw new Error('Command was not approved.')
      const signal = AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(120000)])
      const result = await searchKeepBoth(plan, async candidate => {
        if (signal.aborted) return 'inconclusive'
        return withCandidateCopy(target.project, candidate, signal, async copy => {
          for (const check of checks) {
            const state = await verifyCheck(check, c => replayLocal(c, copy, signal))
            if (state === 'failed') return 'fail' as const
            if (state !== 'passed') return 'inconclusive' as const
          }
          return 'pass' as const
        })
      }, { attempts: 24, milliseconds: 120000 })
      if (!result.candidate) {
        this.message = 'No tested change passed all your checks. Nothing was changed.' +
          (result.inconclusive || result.limited ? ' Some attempts were inconclusive or reached the limit.' : '')
        return null
      }
      let size = 0
      const side = (bytes: Buffer | null) => {
        if (bytes === null) return null
        size += bytes.length
        if (bytes.length > 256 * 1024 || size > 1024 * 1024) throw new Error('The exact preview is too large.')
        const text = displayText(bytes)
        return { text: text ?? bytes.toString('base64'), format: text === null ? 'base64' as const : 'text' as const, hash: hashBytes(bytes) }
      }
      const files = result.candidate.changes.map(c => {
        const before = side(c.current), after = side(c.target)
        const lines = (s: string) => s.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) ?? []
        const diff = (!before || before.format === 'text') && (!after || after.format === 'text')
          ? diffLines(lines(before?.text ?? ''), lines(after?.text ?? '')) : null
        return { path: c.path, before, after, diff }
      })
      const token = randomUUID()
      this.pending = { store: target.store, token, plan, candidate: result.candidate, expires: Date.now() + 600000 }
      this.message = 'Review the proposed change before applying it.'
      return { token, wholeTurn: result.candidate.wholeTurn, checks: checks.length, files }
    } finally { this.busy = false }
  }
  async confirm(target: Project, token: string) {
    const saved = this.pending
    if (!saved || saved.token !== token || saved.store !== target.store || saved.expires < Date.now() || this.busy)
      throw new Error('Create a new preview first.')
    this.pending = undefined; this.busy = true
    try {
      const outcome = await withProtectionKey(target.store, key => applyKeepBoth(target.project, target.store, key,
        saved.plan, saved.candidate, true))
      if (outcome.state !== 'completed') { this.message = 'The fix is incomplete. Check recovery before continuing.'; return outcome }
      const checks = await withProtectionKey(target.store, async key => (await readProtection(target.store, key)).checks)
      let passed = 0
      for (const c of checks) if (await this.approve(target.project, c.start) &&
        await verifyCheck(c, x => replayLocal(x, target.project, this.lifetime.signal)) === 'passed') passed++
      this.message = passed === checks.length ? `Passed your ${passed} checks. Undo is available in History.` :
        `${passed} of ${checks.length} checks passed after applying. Review the results or undo in History.`
      return outcome
    } finally { this.busy = false }
  }
  cancelPreview() { this.pending = undefined }
}
