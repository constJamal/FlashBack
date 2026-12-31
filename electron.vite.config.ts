import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { resolve } from 'node:path'
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'

const nonce = randomBytes(24).toString('base64')
let commit = 'development'
try {
  const value = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  if (/^[a-f0-9]{40}$/.test(value)) commit = value
} catch { /* Source archives can run in development without Git. */ }

export default defineConfig({
  main: { define: { __FLASHBACK_COMMIT__: JSON.stringify(commit) }, build: { rollupOptions: { input: { index: resolve('apps/desktop/src/main/index.ts'), 'key-service': resolve('apps/desktop/src/main/key-service.ts'), 'hook-helper': resolve('packages/cli/src/hook-helper.ts'), 'flashback-cli': resolve('packages/cli/src/flashback.ts'), 'diagnostics-worker': resolve('apps/desktop/src/main/diagnostics-worker.ts'), 'history-worker': resolve('apps/desktop/src/main/history-worker.ts') } } } },
  preload: { build: { rollupOptions: { input: {
    index: resolve('apps/desktop/src/preload/index.ts'),
    'protect-preload': resolve('apps/desktop/src/preload/protect.ts')
  }, output: { format: 'cjs', entryFileNames: '[name].cjs' } } } },
  renderer: {
    root: 'apps/desktop/src/renderer',
    plugins: [react(), tailwindcss(), {
      name: 'development-csp',
      apply: 'serve',
      transformIndexHtml: {
        order: 'pre',
        handler: html => html.replace("script-src 'self'", `script-src 'self' 'nonce-${nonce}'`)
          .replace("style-src 'self'", `style-src 'self' 'nonce-${nonce}'`)
          .replace("connect-src 'none'", "connect-src 'self' ws://127.0.0.1:5173")
      }
    }],
    html: { cspNonce: nonce },
    server: { host: '127.0.0.1', port: 5173, strictPort: true },
    build: { rollupOptions: { input: resolve('apps/desktop/src/renderer/index.html') } }
  }
})
