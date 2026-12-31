import { expect, it, vi } from 'vitest'
import { newerVersion, parseVersion, releaseInfo, validRepository } from '../src/release/updates'
import { checkRelease } from '../../../apps/desktop/src/main/releases'

it('compares versions and rejects unsafe release sources', () => {
  expect(newerVersion('v1.2.0', '1.1.9')).toBe(true)
  expect(newerVersion('1.0.0', '1.0.0-rc.2')).toBe(true)
  expect(newerVersion('1.0.0-rc.10', '1.0.0-rc.2')).toBe(true)
  expect(newerVersion('1.0.0', '1.0.0')).toBe(false)
  expect(parseVersion('1.0.0-01')).toBeNull()
  for (const repo of ['https://github.com/a/b', '../escape', 'a/b?x', 'a/b.git']) expect(validRepository(repo)).toBe(false)
  expect(releaseInfo({ tag_name: 'v2.0.0', html_url: 'https://evil.test' }, 'owner/repo', '1.0.0'))
    .toEqual({ version: 'v2.0.0', url: 'https://github.com/owner/repo/releases/tag/v2.0.0' })
  expect(releaseInfo({ tag_name: 'v2.0.0', draft: true }, 'owner/repo', '1.0.0')).toBeNull()
})
it('checks the public release endpoint and fails safely offline or for invalid data', async () => {
  const request = vi.fn(async (_url: RequestInfo | URL, _options?: RequestInit) => new Response(JSON.stringify({ tag_name: 'v1.1.0' })))
  expect(await checkRelease('owner/repo', '1.0.0', request as typeof fetch)).toMatchObject({ version: 'v1.1.0' })
  expect(request.mock.calls[0]?.[0]).toBe('https://api.github.com/repos/owner/repo/releases/latest')
  await expect(checkRelease('owner/repo', '1.0.0', (async () => { throw new Error('offline') }) as typeof fetch)).rejects.toThrow()
  await expect(checkRelease('owner/repo', '1.0.0', (async () => new Response('{"tag_name":"bad"}')) as typeof fetch)).rejects.toThrow()
})
