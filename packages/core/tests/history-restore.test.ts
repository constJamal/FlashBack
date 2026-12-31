import { it, expect } from 'vitest'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { createCheckpoint } from '../src/capture/checkpoint-operation'
import { CheckpointIndex } from '../src/storage/checkpoint-index'
import { historicalTree } from '../src/history/tree'
import { compareHistory } from '../src/history/diff'
import { previewRestore } from '../src/restore/preview'
import { confirmRestore } from '../src/restore/restore'
import { applyUndo, previewUndo } from '../src/restore/undo'
import { readRestoreJournal } from '../src/restore/journal'

it('keeps inspection read only and connects file and whole-project previews to safe restore', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-history-restore-')), project = join(root, 'project'), store = join(root, 'vault'), key = randomBytes(32)
  try {
    await mkdir(project)
    await writeFile(join(project, 'a'), 'old')
    await writeFile(join(project, 'missing'), 'saved')
    await createCheckpoint(project, store, key)
    const entries = async () => (await CheckpointIndex.open(join(store, 'index'), key)).list()
    const first = (await entries())[0]
    await writeFile(join(project, 'a'), 'new')
    await rm(join(project, 'missing'))
    await writeFile(join(project, 'later'), 'new file')
    await createCheckpoint(project, store, key)
    await historicalTree(store, key, first.id)
    await compareHistory(project, store, key, { checkpoint: first.id, path: 'a', comparison: 'working' })
    const file = { kind: 'file' as const, checkpoint: first.id, path: 'a' }
    const one = await previewRestore(project, store, key, file)
    expect(one.operations.map(o => o.action)).toEqual(['overwrite'])
    const whole = { kind: 'checkpoint' as const, checkpoint: first.id }
    const preview = await previewRestore(project, store, key, whole)
    expect(preview.operations.map(o => o.action).sort()).toEqual(['create', 'overwrite'])
    expect(preview.warnings.some(w => w.path === 'later')).toBe(true)
    await writeFile(join(project, 'missing'), 'saved')
    const withNoMissing = await previewRestore(project, store, key, whole)
    expect(withNoMissing.operations.some(o => o.path === 'later' && o.action === 'delete')).toBe(true)
    await rm(join(project, 'missing'))
    expect(await readFile(join(project, 'a'), 'utf8')).toBe('new')
    expect(await readRestoreJournal(store, key)).toBeNull()
    await expect(confirmRestore(project, store, key, whole, preview, false)).rejects.toThrow('Confirmation')
    await writeFile(join(project, 'a'), 'intervening')
    await expect(confirmRestore(project, store, key, whole, preview, true)).rejects.toThrow()
    await writeFile(join(project, 'a'), 'new')
    const fresh = await previewRestore(project, store, key, whole)
    expect((await confirmRestore(project, store, key, whole, fresh, true)).state).toBe('completed')
    const journal = await readRestoreJournal(store, key)
    expect(journal?.history.at(-1)?.targetCheckpoint).toBe(first.id)
    expect((await entries()).find(e => e.id === journal?.history.at(-1)?.safety)?.pinned).toBe(true)
    expect((await applyUndo(project, store, key, await previewUndo(project, store, key), true)).state).toBe('completed')
    expect(await readFile(join(project, 'a'), 'utf8')).toBe('new')
    expect((await applyUndo(project, store, key, await previewUndo(project, store, key), true)).state).toBe('completed')
    expect(await readFile(join(project, 'a'), 'utf8')).toBe('old')
  } finally { await rm(root, { recursive: true, force: true }) }
})
