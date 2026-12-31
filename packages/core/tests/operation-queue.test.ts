import { expect, it } from 'vitest'
import { OperationQueue } from '../src/storage/operation-queue'

it('waits for each complete job and continues after a failure', async () => {
  const queue = new OperationQueue()
  const events: string[] = []
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  const first = queue.run(async () => { events.push('first start'); await wait; events.push('first end'); throw new Error('failed') })
  const second = queue.run(async () => { events.push('second'); return 42 })
  await Promise.resolve()
  expect(events).toEqual(['first start'])
  release()
  await expect(first).rejects.toThrow('failed')
  await expect(second).resolves.toBe(42)
  await queue.drain()
  expect(events).toEqual(['first start', 'first end', 'second'])
})
