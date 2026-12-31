import { it, expect } from 'vitest'
import { randomBytes } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCheckpoint } from '../src/capture/checkpoint-operation'
import { captureIncremental } from '../src/capture/incremental'
import { reconcileCapture } from '../src/capture/reconcile'
import { watchProject } from '../src/capture/watcher'
import { CheckpointIndex } from '../src/storage/checkpoint-index'
import { defaultPolicy, exclusionReason, readStoragePolicy, writeStoragePolicy } from '../src/storage/storage-policy'

it('applies the same project policy to manual, incremental and reconciled captures', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fb-policy-')), project = join(root, 'project'), store = join(root, 'store'), key = randomBytes(32)
  try {
    await mkdir(project); await mkdir(store)
    await mkdir(join(project, 'node_modules')); await mkdir(join(project, 'private'))
    await writeFile(join(project, 'node_modules', 'a.txt'), 'dependency')
    await writeFile(join(project, 'private', 'secret.txt'), 'secret')
    await writeFile(join(project, 'small.txt'), 'small')
    await writeFile(join(project, 'large.txt'), Buffer.alloc(100))
    const policy = { ...defaultPolicy(), exclusions: ['private'], maxFileBytes: 20 }
    await writeStoragePolicy(store, key, policy)
    expect(await readStoragePolicy(store, key)).toEqual(policy)
    const settings = await readFile(join(store, 'storage-policy.enc'))
    expect(settings.includes(Buffer.from('private'))).toBe(false)
    await createCheckpoint(project, store, key)
    const index = await CheckpointIndex.open(join(store, 'index'), key)
    const first = (await index.list())[0]
    expect(Object.keys(first.files).sort()).toEqual(['node_modules/a.txt', 'small.txt'])
    expect(first.skipped?.map(s => s.path)).toEqual(expect.arrayContaining(['private', 'large.txt']))
    expect(first.policy).toEqual(policy)
    await writeFile(join(project, 'small.txt'), 'changed')
    const delta = await captureIncremental(project, store, key, ['small.txt'])
    expect(delta.changed).toContain('small.txt')
    const excluded = await captureIncremental(project, store, key, ['private/secret.txt'])
    expect(excluded.reconcileRequired).toBe(true)
    await writeStoragePolicy(store, key, { ...policy, exclusions: ['node_modules'] })
    const reconciled = await reconcileCapture(project, store, key)
    expect(reconciled.changed).toEqual(expect.arrayContaining(['private/secret.txt', 'node_modules/a.txt']))
    const last = (await (await CheckpointIndex.open(join(store, 'index'), key)).list()).at(-1)!
    expect(last.files['private/secret.txt']).toBeDefined()
    expect(last.files['node_modules/a.txt']).toBeUndefined()
    const broken = Buffer.from(settings); broken[broken.length - 1] ^= 1
    await writeFile(join(store, 'storage-policy.enc'), broken)
    await expect(readStoragePolicy(store, key)).rejects.toThrow()
    await expect(createCheckpoint(project, store, key)).rejects.toThrow()
  } finally { key.fill(0); await rm(root, { recursive: true, force: true }) }
})

it('filters watcher notifications using the current policy and validates rules', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fb-policy-watch-'))
  let policy = defaultPolicy()
  const batches: Array<string[] | null> = []
  const watcher = watchProject(root, async paths => { batches.push(paths); return true }, {
    isExcluded: path => Boolean(exclusionReason(path, policy)), debounceMs: 60000
  })
  try {
    watcher.notify('node_modules/a.txt'); await watcher.flush()
    expect(batches).toEqual([])
    policy = { ...policy, exclusions: ['private'] }
    watcher.notify('node_modules/a.txt'); watcher.notify('private/a.txt'); await watcher.flush()
    expect(batches).toEqual([['node_modules/a.txt']])
    expect(exclusionReason('.git/config', policy)).toBeTruthy()
    expect(exclusionReason('data.sqlite', policy)).toBeTruthy()
  } finally { await watcher.close(); await rm(root, { recursive: true, force: true }) }
})
