import { it, expect } from 'vitest'
import { createCipheriv, createHmac, randomBytes } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCheckpoint } from '../src/capture/checkpoint-operation'
import { CheckpointIndex } from '../src/storage/checkpoint-index'
import { EncryptedVault } from '../src/storage/encrypted-vault'
import { previewRestore } from '../src/restore/preview'
import { confirmRestore } from '../src/restore/restore'
import { previewUndo, applyUndo } from '../src/restore/undo'
import { cleanupPreview, cleanupConfirmed } from '../src/storage/cleanup'
import { writeRetention } from '../src/storage/retention-settings'

it('restores, undoes and cleans up a history containing legacy and compressed blobs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fb-mixed-format-')), project = join(root, 'project'), store = join(root, 'vault'), key = randomBytes(32)
  try {
    await mkdir(project); await mkdir(store)
    const old = Buffer.from('old content '.repeat(500)), next = Buffer.from('new content '.repeat(500))
    await writeFile(join(project, 'a.txt'), old)
    await createCheckpoint(project, store, key)
    const index = await CheckpointIndex.open(join(store, 'index'), key)
    const first = (await index.list())[0], id = first.files['a.txt']
    const nonce = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, nonce)
    expect(id).toBe(createHmac('sha256', key).update('flashback-blob-v1').update(Buffer.from([0])).update(old).digest('hex'))
    cipher.setAAD(Buffer.from(id, 'hex'))
    await writeFile(join(store, 'blobs', id), Buffer.concat([Buffer.from('FBV1'), nonce, cipher.update(old), cipher.final(), cipher.getAuthTag()]))
    await writeFile(join(project, 'a.txt'), next); await createCheckpoint(project, store, key)
    const second = (await (await CheckpointIndex.open(join(store, 'index'), key)).list()).at(-1)!
    expect((await readFile(join(store, 'blobs', second.files['a.txt']))).subarray(0, 4).toString()).toBe('FBV2')
    const selection = { kind: 'checkpoint' as const, checkpoint: first.id }
    expect((await confirmRestore(project, store, key, selection, await previewRestore(project, store, key, selection), true)).state).toBe('completed')
    expect(await readFile(join(project, 'a.txt'))).toEqual(old)
    expect((await applyUndo(project, store, key, await previewUndo(project, store, key), true)).state).toBe('completed')
    expect(await readFile(join(project, 'a.txt'))).toEqual(next)
    await (await CheckpointIndex.open(join(store, 'index'), key)).setPinned(first.id, true)
    await writeRetention(store, key, 0)
    const preview = await cleanupPreview(store, key)
    await cleanupConfirmed(store, key, preview.token)
    const vault = await EncryptedVault.open(join(store, 'blobs'), key)
    expect(await vault.get(id)).toEqual(old)
    const blob = join(store, 'blobs', id), damaged = await readFile(blob)
    damaged[damaged.length - 1] ^= 1; await writeFile(blob, damaged)
    await expect(vault.get(id)).rejects.toThrow()
  } finally { key.fill(0); await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) }
})
