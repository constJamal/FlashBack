import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { attributeCheck, localUrl, newCheck, readProtection, sameProtectedState, validSelector, verifyCheck, writeProtection } from '../src/protection/checks'

const roots: string[] = []
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })
const check = () => newCheck({ name: 'Login', start: 'npm run dev', url: 'http://localhost:3000/',
  actions: [{ kind: 'input', selector: 'html > body > input', value: 'private-test-password' }],
  success: { selector: 'html > body > main', text: 'Welcome' }, verifiedAt: randomUUID() })

describe('local protection', () => {
  it('limits addresses and selectors to the selected local origin', () => {
    expect(localUrl('http://localhost:3000/a', 'http://localhost:3000').pathname).toBe('/a')
    for (const url of ['https://example.com', 'file:///C:/secret', 'http://localhost.evil.test', 'http://user@localhost:3000',
      'http://127.0.0.1:3001']) expect(() => localUrl(url, 'http://localhost:3000')).toThrow()
    expect(validSelector('html:nth-of-type(1) > body:nth-of-type(1) > input:nth-of-type(2)')).toBe(true)
    expect(validSelector('body, script')).toBe(false)
  })
  it('encrypts recorded inputs and rejects a wrong key', async () => {
    const root = await mkdtemp(join(tmpdir(), 'flashback-protect-')); roots.push(root)
    const key = randomBytes(32), c = check()
    await writeProtection(root, key, { version: 1, checks: [c] })
    const disk = await readFile(join(root, 'protection.enc'))
    expect(disk.includes(Buffer.from('private-test-password'))).toBe(false)
    expect(disk.includes(key)).toBe(false)
    expect((await readProtection(root, key)).checks).toEqual([c])
    await expect(readProtection(root, randomBytes(32))).rejects.toThrow()
  })
  it('reruns failures and distinguishes flaky and build failures', async () => {
    const c = check()
    const results = ['failed', 'passed'] as const
    let i = 0
    expect(await verifyCheck(c, async () => results[i++])).toBe('flaky')
    expect(i).toBe(2)
    expect(await verifyCheck(c, async () => 'failed')).toBe('failed')
    expect(await verifyCheck(c, async () => 'build-failed')).toBe('build-failed')
    expect(await verifyCheck(c, async () => { throw new Error('private') })).toBe('inconclusive')
  })
  it('attributes only verified transitions and compares complete recorded states', () => {
    expect(attributeCheck('passed', 'failed', true, false)).toBe('turn')
    expect(attributeCheck('passed', 'failed', false, false)).toBe('uncertain')
    expect(attributeCheck('passed', 'failed', true, true)).toBe('uncertain')
    expect(attributeCheck(undefined, 'failed', true, false)).toBe('uncertain')
    expect(attributeCheck('passed', 'flaky', true, false)).toBe('unattributed')
    expect(sameProtectedState({ files: { a: '1', b: '2' } }, { files: { b: '2', a: '1' } })).toBe(true)
    expect(sameProtectedState({ files: { a: '1' } }, { files: { a: '2' } })).toBe(false)
    expect(sameProtectedState(undefined, { files: {} })).toBe(false)
  })
})
