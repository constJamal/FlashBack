import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: 'apps/desktop/tests',
  testMatch: '**/*.spec.ts',
  workers: 1,
  timeout: 30000,
  // Cold Windows DPAPI and path-attribute checks can take more than 5 seconds.
  expect: { timeout: 20000 },
  reporter: 'list'
})
