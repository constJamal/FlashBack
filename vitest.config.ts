import { defineConfig } from 'vitest/config'
// Limit concurrent Windows workers while tests start real PowerShell processes.
export default defineConfig({ test: { include: ['apps/desktop/tests/**/*.test.ts', 'packages/**/*.test.ts'], testTimeout: 20000,
  maxWorkers: process.platform === 'win32' ? 2 : 4 } })
