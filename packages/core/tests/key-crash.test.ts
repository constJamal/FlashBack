import { it, expect } from 'vitest'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { openOrCreateKey } from '../src/storage/key-store'
import { testProtector } from './key-crash-protector'

for (const stage of ['open', 'write', 'link']) {
  it(`recovers when key creation is killed after ${stage}`, async () => {
    const root = await mkdtemp(join(tmpdir(), 'flashback-key-crash-'))
    const child = spawn(resolve('node_modules/node/bin/node.exe'), ['--import', 'tsx', resolve('packages/core/tests/key-crash-child.ts'), root, stage], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    try {
      await new Promise<void>((ready, reject) => {
        const timer = setTimeout(() => reject(new Error('key creation did not reach boundary')), 15000)
        child.stdout.once('data', () => { clearTimeout(timer); ready() })
        child.once('error', reject)
        child.once('exit', () => { clearTimeout(timer); reject(new Error('key creation exited early')) })
      })
      const names = await readdir(root)
      const pending = names.find(name => name.startsWith('.key-pending-'))!
      const bytes = await readFile(join(root, pending))
      const expected = stage === 'open' ? undefined : Buffer.from(await testProtector.decrypt(bytes), 'base64')
      const exited = new Promise<void>(done => child.once('exit', () => done()))
      child.kill(); await exited
      const recovered = await openOrCreateKey(root, testProtector)
      if (expected) expect(recovered).toEqual(expected)
      expect(await openOrCreateKey(root, testProtector)).toEqual(recovered)
      expect(await readdir(root)).toEqual(['key.protected'])
    } finally { child.kill(); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) }
  }, 30000)
}
