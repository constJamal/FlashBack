import { expect, it } from 'vitest'
import { fork } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'
import { createCheckpoint } from '../src/capture/checkpoint-operation'
import { readRestoreJournal } from '../src/restore/journal'
import { recoverRestore } from '../src/restore/transaction'

async function killAt(root: string, key: Buffer, point: string, mode = 'restore') {
  const worker = fileURLToPath(new URL('../../../scripts/fixtures/restore-worker.ts', import.meta.url))
  const child = fork(worker, [], { execArgv: ['--import', 'tsx'], env: { ...process.env, FLASHBACK_RESTORE_FIXTURE: root,
    FLASHBACK_FIXTURE_KEY: key.toString('hex'), FLASHBACK_FIXTURE_BOUNDARY: point, FLASHBACK_FIXTURE_MODE: mode }, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] })
  let errors = ''
  child.stderr?.on('data', chunk => { errors += String(chunk) })
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error('Boundary timeout: ' + point + ' ' + errors)) }, 15000)
    child.on('message', message => {
      if ((message as { point?: string }).point === point) { clearTimeout(timer); child.kill() }
    })
    child.on('exit', () => { clearTimeout(timer); if (child.killed) resolve(); else reject(new Error('Worker exited early: ' + errors)) })
    child.on('error', error => { clearTimeout(timer); reject(error) })
  })
}
it.each(['afterJournal', 'beforeTemporary', 'afterTemporary', 'afterWrite', 'afterCompleted', 'beforeComplete'])('recovers a killed restore at %s', async point => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-restore-crash-')), project = join(root, 'project'), store = join(root, 'store'), key = randomBytes(32)
  try {
    await mkdir(project); await writeFile(join(project, 'a'), 'target-secret'); await createCheckpoint(project, store, key)
    await writeFile(join(project, 'a'), 'before-secret')
    await killAt(root, key, point)
    expect((await readRestoreJournal(store, key))?.pending).toBeTruthy()
    const raw = await readFile(join(store, 'restore.enc'))
    expect(raw.includes(Buffer.from('before-secret')) || raw.includes(Buffer.from(project))).toBe(false)
    expect((await recoverRestore(project, store, key)).state).toBe('completed')
    expect(await readFile(join(project, 'a'), 'utf8')).toBe('before-secret')
    expect((await readRestoreJournal(store, key))?.pending).toBeNull()
  } finally { await rm(root, { recursive: true, force: true }) }
}, 30000)

it('does not overwrite edits made after a crash', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-restore-conflict-')), project = join(root, 'project'), store = join(root, 'store'), key = randomBytes(32)
  try {
    await mkdir(project); await writeFile(join(project, 'a'), 'target'); await createCheckpoint(project, store, key)
    await writeFile(join(project, 'a'), 'before'); await killAt(root, key, 'afterWrite')
    await writeFile(join(project, 'a'), 'external edit')
    expect(await recoverRestore(project, store, key)).toMatchObject({ state: 'recovery-required', conflicts: ['a'] })
    expect(await readFile(join(project, 'a'), 'utf8')).toBe('external edit')
  } finally { await rm(root, { recursive: true, force: true }) }
}, 30000)

it.each(['recovery-afterTemporary', 'recovery-afterWrite', 'recovery-afterCompleted'])('resumes interrupted %s', async point => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-recovery-crash-')), project = join(root, 'project'), store = join(root, 'store'), key = randomBytes(32)
  try {
    await mkdir(project); await writeFile(join(project, 'a'), 'target'); await createCheckpoint(project, store, key)
    await writeFile(join(project, 'a'), 'before'); await killAt(root, key, 'afterWrite')
    await killAt(root, key, point, 'recover')
    expect((await recoverRestore(project, store, key)).state).toBe('completed')
    expect(await readFile(join(project, 'a'), 'utf8')).toBe('before')
  } finally { await rm(root, { recursive: true, force: true }) }
}, 30000)

