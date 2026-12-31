import { describe, expect, it } from 'vitest'
import { isTrustedSender } from '../src/main/security'

describe('IPC sender validation', () => {
  const trusted = 'file:///D:/FlashBack/out/renderer/index.html'
  it('accepts only the exact app document and its main frame', () => {
    expect(isTrustedSender(trusted, trusted, true)).toBe(true)
    expect(isTrustedSender('https://example.com', trusted, true)).toBe(false)
    expect(isTrustedSender(trusted + '?untrusted', trusted, true)).toBe(false)
    expect(isTrustedSender(trusted, trusted, false)).toBe(false)
  })
})
