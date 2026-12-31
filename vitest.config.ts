import { defineConfig } from 'vitest/config'
// Bound Windows worker contention while tests exercise real PowerShell processes.
export default defineConfig({ test: { include: ['apps/desktop/tests/**/*.test.ts', 'packages/**/*.test.ts'], testTimeout: 20000, maxWorkers: 4 } })
