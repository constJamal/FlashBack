import { it, expect } from 'vitest'
import { minimalEnvironment } from '../src/environment'
it('does not forward unrelated credentials into helper processes', () => {
  process.env.FLASHBACK_TEST_API_KEY = 'private-marker'
  try {
    expect(minimalEnvironment()).not.toHaveProperty('FLASHBACK_TEST_API_KEY')
    expect(Object.keys(minimalEnvironment()).some(key => key.toLowerCase() === 'path')).toBe(true)
  } finally { delete process.env.FLASHBACK_TEST_API_KEY }
})
