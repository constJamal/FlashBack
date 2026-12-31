import { expect, it } from 'vitest'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { createCheckpoint } from '../src/capture/checkpoint-operation'
import { captureIncremental } from '../src/capture/incremental'
import { CheckpointIndex } from '../src/storage/checkpoint-index'
import { previewRestore } from '../src/restore/preview'
import { confirmRestore } from '../src/restore/restore'
import { branchMap, branchViews } from '../src/history/branches'
import { cleanupConfirmed, cleanupPreview } from '../src/storage/cleanup'
import { writeRetention } from '../src/storage/retention-settings'
import { readRestoreJournal } from '../src/restore/journal'
import { applyUndo, previewUndo } from '../src/restore/undo'
import { EncryptedVault } from '../src/storage/encrypted-vault'
import { historicalTree } from '../src/history/tree'
import { compareHistory } from '../src/history/diff'

it('forks only from recorded restores, preserves both histories and protects them on cleanup', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-branches-')), project = join(root, 'project'), store = join(root, 'vault'), key = randomBytes(32)
  const index = () => CheckpointIndex.open(join(store, 'index'), key)
  const list = async () => (await index()).list()
  const save = async (text: string) => {
    await writeFile(join(project, 'a.txt'), text)
    await createCheckpoint(project, store, key, {}, 'manual')
    return (await list()).at(-1)!
  }
  const restore = async (id: string) => {
    const selection = { kind: 'checkpoint' as const, checkpoint: id }
    const preview = await previewRestore(project, store, key, selection)
    return confirmRestore(project, store, key, selection, preview, true)
  }
  try {
    await mkdir(project)
    const a = await save('A'), b = await save('B'), c = await save('C')
    expect((await restore(b.id)).state).toBe('completed')
    expect(await readFile(join(project, 'a.txt'), 'utf8')).toBe('B')
    await writeFile(join(project, 'a.txt'), 'E')
    await captureIncremental(project, store, key, ['a.txt'])
    const e = (await list()).at(-1)!
    expect(e.parent).toBe(b.id)
    expect(e.branch?.from).toBe(b.id)
    expect(e.branch?.id).not.toBe(c.branch?.id)
    const f = await save('F')
    expect(f.parent).toBe(e.id)
    expect(f.branch?.id).toBe(e.branch?.id)
    expect((await restore(b.id)).state).toBe('completed')
    const g = await save('G')
    expect(g.parent).toBe(b.id)
    expect(g.branch?.id).not.toBe(e.branch?.id)
    await (await index()).renameBranch(e.branch!.id, 'Experiment')
    await expect((await index()).renameBranch(g.branch!.id, 'Experiment')).rejects.toThrow()
    const reopened = await list(), views = branchViews(reopened, await readRestoreJournal(store, key))
    expect(views.map(v => v.name)).toEqual(['Main', 'Experiment', 'Branch 2'])
    expect(views.find(v => v.active)?.id).toBe(g.branch?.id)
    expect(branchMap(reopened).get(c.id)?.id).toBe(a.branch?.id)
    await (await index()).setPinned(c.id, true)
    await writeRetention(store, key, 0)
    const preview = await cleanupPreview(store, key)
    const remove = preview.remove.map(r => r.id)
    for (const id of [a.id, b.id, c.id, e.id, f.id, g.id]) expect(remove).not.toContain(id)
    await cleanupConfirmed(store, key, preview.token)
    const remaining = await list()
    for (const id of [a.id, b.id, c.id, e.id, f.id, g.id]) expect(remaining.some(r => r.id === id)).toBe(true)
    const vault = await EncryptedVault.open(join(store, 'blobs'), key)
    expect((await vault.get(remaining.find(r => r.id === c.id)!.files['a.txt'])).toString()).toBe('C')
    expect(await readFile(join(project, 'a.txt'), 'utf8')).toBe('G')
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('fully reconciles after rewind even if the watcher reports only one changed path', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-branch-delta-')), project = join(root, 'project'), store = join(root, 'vault'), key = randomBytes(32)
  try {
    await mkdir(project)
    await writeFile(join(project, 'a'), 'old-a'); await writeFile(join(project, 'b'), 'old-b')
    await createCheckpoint(project, store, key)
    const index = () => CheckpointIndex.open(join(store, 'index'), key)
    const first = (await (await index()).list())[0]
    await writeFile(join(project, 'a'), 'new-a'); await writeFile(join(project, 'b'), 'new-b')
    await createCheckpoint(project, store, key)
    const selection = { kind: 'checkpoint' as const, checkpoint: first.id }
    const p = await previewRestore(project, store, key, selection)
    expect((await confirmRestore(project, store, key, selection, p, true)).state).toBe('completed')
    await writeFile(join(project, 'a'), 'branch-a')
    const result = await captureIncremental(project, store, key, ['a'])
    expect(result.reconciled).toBe(true)
    const last = (await (await index()).list()).at(-1)!
    expect(last.parent).toBe(first.id)
    expect(last.files.b).toBe(first.files.b)
    expect(last.files.a).not.toBe(first.files.a)
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('keeps the old index intact on interrupted fork publication and supports undo and redo', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-branch-failure-')), project = join(root, 'project'), store = join(root, 'vault'), key = randomBytes(32)
  try {
    await mkdir(project); await writeFile(join(project, 'a'), 'A')
    await createCheckpoint(project, store, key)
    const index = () => CheckpointIndex.open(join(store, 'index'), key)
    const first = (await (await index()).list())[0]
    await writeFile(join(project, 'a'), 'B'); await createCheckpoint(project, store, key)
    const selection = { kind: 'checkpoint' as const, checkpoint: first.id }
    const p = await previewRestore(project, store, key, selection)
    await confirmRestore(project, store, key, selection, p, true)
    const before = await readFile(join(store, 'index', 'index.enc'))
    await expect(createCheckpoint(project, store, key, { beforePublish: async () => { throw new Error('interrupted') } })).rejects.toThrow('interrupted')
    expect(await readFile(join(store, 'index', 'index.enc'))).toEqual(before)
    expect((await applyUndo(project, store, key, await previewUndo(project, store, key), true)).state).toBe('completed')
    expect(await readFile(join(project, 'a'), 'utf8')).toBe('B')
    expect((await applyUndo(project, store, key, await previewUndo(project, store, key), true)).state).toBe('completed')
    expect(await readFile(join(project, 'a'), 'utf8')).toBe('A')
    await createCheckpoint(project, store, key)
    expect((await (await index()).list()).at(-1)?.branch).toBeDefined()
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('does not infer a whole-project branch after restoring only one file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-file-branch-')), project = join(root, 'project'), store = join(root, 'vault'), key = randomBytes(32)
  try {
    await mkdir(project); await writeFile(join(project, 'a'), 'A'); await writeFile(join(project, 'b'), 'A')
    await createCheckpoint(project, store, key)
    const index = () => CheckpointIndex.open(join(store, 'index'), key)
    const first = (await (await index()).list())[0]
    await writeFile(join(project, 'a'), 'B'); await writeFile(join(project, 'b'), 'B')
    await createCheckpoint(project, store, key)
    const selection = { kind: 'file' as const, checkpoint: first.id, path: 'a' }
    const preview = await previewRestore(project, store, key, selection)
    expect((await confirmRestore(project, store, key, selection, preview, true)).state).toBe('completed')
    await createCheckpoint(project, store, key)
    const last = (await (await index()).list()).at(-1)!
    expect(last.parent).toBeNull()
    expect(last.unknownAfterRestore).toBeDefined()
    expect(branchMap(await (await index()).list()).get(last.id)).toBeNull()
    const tree = await historicalTree(store, key, last.id)
    expect(tree.parentKnown).toBe(false)
    expect(tree.files.find(f => f.path === 'a')?.kind).toBe('unknown')
    expect(tree.files.find(f => f.path === 'b')?.kind).toBe('unknown')
    const comparison = await compareHistory(project, store, key, { checkpoint: last.id, path: 'a', comparison: 'parent' })
    expect(comparison.state).toBe('unavailable')
    expect(comparison.reason).toBe('Parent checkpoint is unknown')
    expect(await readFile(join(project, 'b'), 'utf8')).toBe('B')
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('keeps branch names encrypted and preserves Git files across an interrupted rename', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-branch-private-')), project = join(root, 'project'), store = join(root, 'vault'), key = randomBytes(32)
  try {
    await mkdir(join(project, '.git'), { recursive: true })
    const gitPath = join(project, '.git', 'config'), gitContent = 'private git configuration remains untouched'
    await writeFile(gitPath, gitContent)
    await writeFile(join(project, 'a'), 'A')
    await createCheckpoint(project, store, key)
    const openIndex = () => CheckpointIndex.open(join(store, 'index'), key)
    const first = (await (await openIndex()).list())[0]
    await writeFile(join(project, 'a'), 'B')
    await createCheckpoint(project, store, key)
    const selection = { kind: 'checkpoint' as const, checkpoint: first.id }
    const preview = await previewRestore(project, store, key, selection)
    expect((await confirmRestore(project, store, key, selection, preview, true)).state).toBe('completed')
    await writeFile(join(project, 'a'), 'C')
    await createCheckpoint(project, store, key)
    const branch = (await (await openIndex()).list()).at(-1)!.branch!
    const indexPath = join(store, 'index', 'index.enc')
    const before = await readFile(indexPath)
    const secretName = 'private-branch-marker-76d552'
    await expect((await openIndex()).renameBranch(branch.id, secretName, async () => { throw new Error('interrupted rename') })).rejects.toThrow('interrupted rename')
    expect(await readFile(indexPath)).toEqual(before)
    expect((await (await openIndex()).list()).at(-1)!.branch!.name).toBe(branch.name)
    expect(await readFile(gitPath, 'utf8')).toBe(gitContent)
    await (await openIndex()).renameBranch(branch.id, secretName)
    expect((await readFile(indexPath)).includes(Buffer.from(secretName))).toBe(false)
    expect((await (await openIndex()).list()).at(-1)!.branch!.name).toBe(secretName)
    expect(await readFile(gitPath, 'utf8')).toBe(gitContent)
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('recovers the prior branch name when the process dies before publishing a rename', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-branch-kill-')), project = join(root, 'project'), store = join(root, 'vault'), key = randomBytes(32)
  try {
    await mkdir(project)
    await writeFile(join(project, 'a'), 'A')
    await createCheckpoint(project, store, key)
    const index = () => CheckpointIndex.open(join(store, 'index'), key)
    const first = (await (await index()).list())[0]
    const { spawn } = await import('node:child_process')
    const { resolve } = await import('node:path')
    const child = spawn(resolve('node_modules/node/bin/node.exe'), ['--import', 'tsx', resolve('packages/core/tests/branch-rename-crash-child.ts'), join(store, 'index'), key.toString('hex'), first.branch!.id], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    try {
      await new Promise<void>((ready, reject) => {
        const timer = setTimeout(() => reject(new Error('rename did not reach boundary')), 15000)
        child.stdout.once('data', () => { clearTimeout(timer); ready() })
        child.once('error', reject)
        child.once('exit', () => { clearTimeout(timer); reject(new Error('rename exited early')) })
      })
      const exited = new Promise<void>(resolveExit => child.once('exit', () => resolveExit()))
      child.kill()
      await exited
    } finally { child.kill() }
    const reopened = (await (await index()).list())[0]
    expect(reopened.branch!.name).toBe('Main')
    expect(reopened.id).toBe(first.id)
    expect(await readFile(join(project, 'a'), 'utf8')).toBe('A')
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) }
}, 30000)

it('preserves the complete disposable Git directory through branching and restore', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-branch-git-')), project = join(root, 'project'), store = join(root, 'vault'), key = randomBytes(32)
  try {
    const { execFileSync } = await import('node:child_process')
    const { readdir } = await import('node:fs/promises')
    const { createHash } = await import('node:crypto')
    await mkdir(project)
    execFileSync('git', ['init', '-q', project], { windowsHide: true })
    await writeFile(join(project, 'a'), 'A')
    execFileSync('git', ['-C', project, 'add', 'a'], { windowsHide: true })
    execFileSync('git', ['-C', project, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'initial'], { windowsHide: true })
    async function gitSnapshot(dir: string, prefix = ''): Promise<string[]> {
      const results: string[] = []
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const relative = prefix ? prefix + '/' + entry.name : entry.name
        const path = join(dir, entry.name)
        if (entry.isDirectory()) results.push(...await gitSnapshot(path, relative))
        else results.push(relative + ':' + createHash('sha256').update(await readFile(path)).digest('hex'))
      }
      return results.sort()
    }
    const before = await gitSnapshot(join(project, '.git'))
    await createCheckpoint(project, store, key)
    const index = () => CheckpointIndex.open(join(store, 'index'), key)
    const first = (await (await index()).list())[0]
    await writeFile(join(project, 'a'), 'B')
    await createCheckpoint(project, store, key)
    const choice = { kind: 'checkpoint' as const, checkpoint: first.id }
    const preview = await previewRestore(project, store, key, choice)
    expect((await confirmRestore(project, store, key, choice, preview, true)).state).toBe('completed')
    await writeFile(join(project, 'a'), 'C')
    await createCheckpoint(project, store, key)
    const branch = (await (await index()).list()).at(-1)!.branch!
    await (await index()).renameBranch(branch.id, 'experiment')
    await writeRetention(store, key, 0)
    const cleanup = await cleanupPreview(store, key)
    await cleanupConfirmed(store, key, cleanup.token)
    expect(await gitSnapshot(join(project, '.git'))).toEqual(before)
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) }
}, 30000)
