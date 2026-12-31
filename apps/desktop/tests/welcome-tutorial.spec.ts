import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('shows the tutorial on first launch, remembers completion and can reopen it', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'flashback-tutorial-'))
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env
  const launch = () => electron.launch({ args: ['.'], env: { ...env, FLASHBACK_TEST_ROOT: profile } })
  let app = await launch()
  try {
    let page = await app.firstWindow()
    const tutorial = page.getByRole('region', { name: 'Welcome tutorial' })
    await expect(tutorial).toBeVisible()
    await tutorial.getByRole('button', { name: 'Next step' }).click()
    await expect(tutorial.getByRole('heading', { name: 'Connect your agent' })).toBeVisible()
    await tutorial.getByRole('button', { name: 'Back' }).click()
    await tutorial.getByRole('button', { name: 'Next step' }).click()
    await tutorial.getByRole('button', { name: 'Next step' }).click()
    await tutorial.getByRole('button', { name: 'Finish tutorial' }).click()
    await expect(tutorial).toHaveCount(0)
    await app.close()
    app = await launch()
    page = await app.firstWindow()
    await expect(page.getByRole('region', { name: 'Welcome tutorial' })).toHaveCount(0)
    await page.getByRole('button', { name: 'Tutorial' }).click()
    await expect(page.getByRole('region', { name: 'Welcome tutorial' })).toBeVisible()
    await page.getByRole('button', { name: 'Skip tutorial' }).click()
    await expect(page.getByRole('region', { name: 'Welcome tutorial' })).toHaveCount(0)
  } finally { await app.close().catch(() => {}); await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) }
})
