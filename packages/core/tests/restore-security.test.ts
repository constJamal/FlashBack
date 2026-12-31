import { expect, it } from 'vitest'
import { mkdtemp, mkdir, readFile, rm, writeFile, link, symlink, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createCheckpoint } from '../src/capture/checkpoint-operation'
import { CheckpointIndex } from '../src/storage/checkpoint-index'
import { EncryptedVault } from '../src/storage/encrypted-vault'
import { previewRestore } from '../src/restore/preview'
import { confirmRestore } from '../src/restore/restore'
import { previewUndo, applyUndo } from '../src/restore/undo'
import { rejectWindowsReparsePoints } from '../src/restore/windows-attributes'
import { checkedPath } from '../src/restore/paths'
import { readRestoreJournal } from '../src/restore/journal'
import { cleanupPreview } from '../src/storage/cleanup'
import { writeRetention } from '../src/storage/retention-settings'

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'flashback-restore-security-')), project = join(root, 'project'), store = join(root, 'store'), key = randomBytes(32)
  await mkdir(project); await writeFile(join(project, 'a'), 'PRIVATE_TARGET_MARKER')
  await createCheckpoint(project, store, key)
  const first = (await (await CheckpointIndex.open(join(store, 'index'), key)).list())[0]
  return { root, project, store, key, selection: { kind: 'checkpoint' as const, checkpoint: first.id } }
}

it('rejects hard links, junctions and Git paths without touching outside content', async () => {
  const f = await fixture()
  try {
    const outside = join(f.root, 'outside'); await writeFile(outside, 'outside')
    await rm(join(f.project, 'a')); await link(outside, join(f.project, 'a'))
    await expect(checkedPath(f.project, 'a')).rejects.toThrow()
    await mkdir(join(f.root, 'other')); await writeFile(join(f.root, 'other', 'file'), 'outside')
    await symlink(join(f.root, 'other'), join(f.project, 'junction'), 'junction')
    await expect(rejectWindowsReparsePoints([join(f.project, 'junction')])).rejects.toThrow()
    await expect(checkedPath(f.project, 'junction/file')).rejects.toThrow()
    for (const path of ['../outside', 'C:/outside', '.git/config', 'nested/.GIT/config', 'file:stream']) {
      await expect(checkedPath(f.project, path)).rejects.toThrow()
    }
    const preview = await previewRestore(f.project, f.store, f.key, f.selection)
    expect(preview.operations).toHaveLength(0)
    expect(await readFile(outside, 'utf8')).toBe('outside')
  } finally { await rm(f.root, { recursive: true, force: true }) }
})

it('rejects corrupt blobs and wrong keys before any project write', async () => {
  const f = await fixture()
  try {
    await writeFile(join(f.project, 'a'), 'PRIVATE_CURRENT_MARKER')
    const preview = await previewRestore(f.project, f.store, f.key, f.selection)
    await expect(previewRestore(f.project, f.store, randomBytes(32), f.selection)).rejects.toThrow()
    const blob = preview.operations[0].target!, file = join(f.store, 'blobs', blob), bytes = await readFile(file)
    bytes[bytes.length - 1] ^= 1; await writeFile(file, bytes)
    await expect(confirmRestore(f.project, f.store, f.key, f.selection, preview, true)).rejects.toThrow()
    expect(await readFile(join(f.project, 'a'), 'utf8')).toBe('PRIVATE_CURRENT_MARKER')
    await expect(readRestoreJournal(f.store, f.key)).resolves.toBeNull()
  } finally { await rm(f.root, { recursive: true, force: true }) }
})

it('preserves encrypted safety history and handles generated restore/undo sequences', async () => {
  const f = await fixture()
  try {
    let seed = 42
    for (let i = 0; i < 8; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0
      const current = 'PRIVATE_CURRENT_MARKER_' + seed
      await writeFile(join(f.project, 'a'), current)
      const preview = await previewRestore(f.project, f.store, f.key, f.selection)
      await expect(confirmRestore(f.project, f.store, f.key, f.selection, preview, false)).rejects.toThrow('Confirmation')
      expect((await confirmRestore(f.project, f.store, f.key, f.selection, preview, true)).state).toBe('completed')
      const undo = await previewUndo(f.project, f.store, f.key)
      if (i % 2 === 0) {
        await writeFile(join(f.project, 'a'), 'external edit')
        await expect(applyUndo(f.project, f.store, f.key, undo, true)).rejects.toThrow()
        expect(await readFile(join(f.project, 'a'), 'utf8')).toBe('external edit')
        await writeFile(join(f.project, 'a'), 'PRIVATE_TARGET_MARKER')
      }
      expect((await applyUndo(f.project, f.store, f.key, await previewUndo(f.project, f.store, f.key), true)).state).toBe('completed')
      expect(await readFile(join(f.project, 'a'), 'utf8')).toBe(current)
    }
    await writeRetention(f.store, f.key, 0)
    expect((await cleanupPreview(f.store, f.key)).remove).toHaveLength(0)
    async function inspect(dir: string) {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name)
        if (entry.isDirectory()) await inspect(path)
        else {
          const bytes = await readFile(path)
          for (const secret of ['PRIVATE_TARGET_MARKER', 'PRIVATE_CURRENT_MARKER', f.project]) expect(bytes.includes(Buffer.from(secret))).toBe(false)
        }
      }
    }
    await inspect(f.store)
  } finally { await rm(f.root, { recursive: true, force: true }) }
}, 60000)

it('keeps an exclusively locked Windows file untouched', async () => {
  const f = await fixture()
  let locker: ReturnType<typeof spawn> | undefined
  try {
    await writeFile(join(f.project, 'a'), 'current')
    const preview = await previewRestore(f.project, f.store, f.key, f.selection)
    const script = "$f=[IO.File]::Open($env:FLASHBACK_TEST_FILE,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None); try { [Console]::WriteLine('READY'); [void][Console]::In.ReadLine() } finally { $f.Dispose() }"
    locker = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { windowsHide: true, env: { ...process.env, FLASHBACK_TEST_FILE: join(f.project, 'a') }, stdio: ['pipe', 'pipe', 'ignore'] })
    const child = locker
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Lock timeout')), 10000)
      child.stdout!.once('data', () => { clearTimeout(timer); resolve() })
      child.once('error', reject); child.once('exit', () => { clearTimeout(timer); reject(new Error('Lock exited')) })
    })
    await expect(confirmRestore(f.project, f.store, f.key, f.selection, preview, true)).rejects.toThrow()
  } finally {
    if (locker) { locker.stdin?.end('\n'); await new Promise<void>(resolve => locker!.once('close', () => resolve())) }
    expect(await readFile(join(f.project, 'a'), 'utf8')).toBe('current')
    await rm(f.root, { recursive: true, force: true })
  }
}, 30000)

it('treats object property names as ordinary filenames', async () => {
  const f = await fixture()
  try {
    await writeFile(join(f.project, 'toString'), 'external')
    const preview = await previewRestore(f.project, f.store, f.key, f.selection)
    expect(preview.warnings).toContainEqual(expect.objectContaining({ path: 'toString' }))
    expect(await readFile(join(f.project, 'toString'), 'utf8')).toBe('external')
  } finally { await rm(f.root, { recursive: true, force: true }) }
})

it('keeps a possible renamed file even when a later checkpoint records it', async () => {
  const f = await fixture()
  try {
    const { rename } = await import('node:fs/promises')
    await rename(join(f.project, 'a'), join(f.project, 'renamed'))
    await createCheckpoint(f.project, f.store, f.key)
    const preview = await previewRestore(f.project, f.store, f.key, f.selection)
    expect(preview.operations).toEqual([expect.objectContaining({ path: 'a', action: 'create' })])
    expect(preview.warnings).toContainEqual({ path: 'renamed', reason: 'Possible renamed file; kept' })
    expect((await confirmRestore(f.project, f.store, f.key, f.selection, preview, true)).state).toBe('completed')
    expect(await readFile(join(f.project, 'a'), 'utf8')).toBe('PRIVATE_TARGET_MARKER')
    expect(await readFile(join(f.project, 'renamed'), 'utf8')).toBe('PRIVATE_TARGET_MARKER')
  } finally { await rm(f.root, { recursive: true, force: true }) }
})
