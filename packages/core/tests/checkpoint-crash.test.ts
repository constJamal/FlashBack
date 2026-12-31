import { it, expect } from 'vitest'
import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { randomBytes } from 'node:crypto'
import { createCheckpoint } from '../src/capture/checkpoint-operation'
import { CheckpointIndex } from '../src/storage/checkpoint-index'
import { recoverTemporaryFiles } from '../src/storage/recovery'

for (const stage of ['blob', 'verify', 'record']) {
  it(`preserves history and permits a new capture after termination at ${stage}`, async () => {
    const root = await mkdtemp(join(tmpdir(), 'flashback-crash-'))
    const project = join(root, 'project'), store = join(root, 'store'), key = randomBytes(32)
    try {
      await mkdir(project)
      await writeFile(join(project, 'sample.txt'), 'original')
      await createCheckpoint(project, store, key)
      const before = await (await CheckpointIndex.open(join(store, 'index'), key)).list()
      await writeFile(join(project, 'sample.txt'), 'changed')
      const child = spawn(resolve('node_modules/node/bin/node.exe'), ['--import', 'tsx', resolve('packages/core/tests/checkpoint-crash-child.ts'), project, store, key.toString('hex'), stage], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
      try {
        await new Promise<void>((resolveReady, reject) => {
          const timer = setTimeout(() => reject(new Error('capture did not reach boundary')), 15000)
          child.stdout.once('data', () => { clearTimeout(timer); resolveReady() })
          child.once('error', reject)
          child.once('exit', () => { clearTimeout(timer); reject(new Error('capture exited early')) })
        })
        const exited = new Promise<void>(resolveExit => child.once('exit', () => resolveExit()))
        child.kill()
        await exited
      } finally { child.kill() }
      await recoverTemporaryFiles(store)
      expect(await (await CheckpointIndex.open(join(store, 'index'), key)).list()).toEqual(before)
      await createCheckpoint(project, store, key)
      expect(await (await CheckpointIndex.open(join(store, 'index'), key)).list()).toHaveLength(2)
    } finally { await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) }
  }, 30000)
}
