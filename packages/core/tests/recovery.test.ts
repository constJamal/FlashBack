import { it, expect } from 'vitest'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { recoverTemporaryFiles } from '../src/storage/recovery'

it('removes only recognized interrupted temporary files, preserving published and unrelated files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flashback-recovery-'))
  try {
    await mkdir(join(root, 'index')); await mkdir(join(root, 'blobs'))
    await writeFile(join(root, 'index', `.index-${'a'.repeat(32)}`), 'encrypted-temp')
    await writeFile(join(root, 'blobs', `.pending-${'b'.repeat(32)}`), 'encrypted-temp')
    await writeFile(join(root, 'index', 'index.enc'), 'published')
    await writeFile(join(root, 'blobs', '.pending-user-notes'), 'unrelated')
    expect(await recoverTemporaryFiles(root)).toBe(2)
    expect(await readdir(join(root, 'index'))).toEqual(['index.enc'])
    expect(await readFile(join(root, 'blobs', '.pending-user-notes'), 'utf8')).toBe('unrelated')
  } finally { await rm(root, { recursive: true, force: true }) }
})
