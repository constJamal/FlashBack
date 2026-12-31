import { expect, it } from 'vitest'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { createCheckpoint } from '../src/capture/checkpoint-operation'
import { CheckpointIndex } from '../src/storage/checkpoint-index'
import { previewRestore } from '../src/restore/preview'
import { prepareRestore } from '../src/restore/prepare'
import { transact } from '../src/restore/transaction'
import { applyUndo, previewUndo } from '../src/restore/undo'
import { readRestoreJournal } from '../src/restore/journal'

it('undoes and redoes a whole restore and refuses edits made after it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-undo-')), project = join(root, 'project'), store = join(root, 'store'), key = randomBytes(32)
  try {
    await mkdir(project); await writeFile(join(project, 'a'), 'old'); await createCheckpoint(project, store, key)
    const first = (await (await CheckpointIndex.open(join(store, 'index'), key)).list())[0]
    await writeFile(join(project, 'a'), 'current')
    const selection = { kind: 'checkpoint' as const, checkpoint: first.id }
    const preview = await previewRestore(project, store, key, selection)
    const p = await prepareRestore(project, store, key, selection, preview)
    expect((await transact(project, store, key, p.safety, p.changes, p.originals)).state).toBe('completed')
    const undo = await previewUndo(project, store, key)
    await expect(applyUndo(project, store, key, undo, false)).rejects.toThrow('Confirmation')
    await writeFile(join(project, 'a'), 'external')
    await expect(applyUndo(project, store, key, undo, true)).rejects.toThrow('blocked')
    expect(await readFile(join(project, 'a'), 'utf8')).toBe('external')
    await writeFile(join(project, 'a'), 'old')
    expect((await applyUndo(project, store, key, await previewUndo(project, store, key), true)).state).toBe('completed')
    expect(await readFile(join(project, 'a'), 'utf8')).toBe('current')
    expect((await applyUndo(project, store, key, await previewUndo(project, store, key), true)).state).toBe('completed')
    expect(await readFile(join(project, 'a'), 'utf8')).toBe('old')
    expect((await readRestoreJournal(store, key))?.history.map(t => t.kind)).toEqual(['restore', 'undo', 'redo'])
    const entries = await (await CheckpointIndex.open(join(store, 'index'), key)).list()
    expect(entries[0].id).toBe(first.id)
    expect(entries.slice(1).every(e => e.pinned)).toBe(true)
  } finally { await rm(root, { recursive: true, force: true }) }
})

