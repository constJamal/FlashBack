import { it, expect } from 'vitest'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { captureFiles } from '../src/capture/checkpoint-capture'

it('preserves capture results and propagates save failures with bounded concurrency', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fb-scan-'))
  try {
    await mkdir(join(root, 'nested'))
    await Promise.all(Array.from({ length: 60 }, (_, i) => writeFile(join(root, 'nested', i + '.txt'), String(i))))
    const save = async (_: string, bytes: Buffer) => bytes.toString('hex')
    const sequential = await captureFiles(root, save)
    const parallel = await captureFiles(root, save, { concurrency: 24 })
    expect(parallel).toEqual(sequential)
    await expect(captureFiles(root, async () => { throw new Error('injected write failure') }, { concurrency: 24 })).rejects.toThrow('injected write failure')
    await expect(captureFiles(root, save, { concurrency: 33 })).rejects.toThrow()
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 5 }) }
})
