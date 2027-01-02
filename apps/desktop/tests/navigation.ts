import type { Page } from '@playwright/test'

export async function openAdvanced(page: Page) {
  const advanced = page.locator('nav details')
  if (!await advanced.evaluate((el: HTMLDetailsElement) => el.open))
    await advanced.locator('summary').click()
}

export async function openHistory(page: Page) {
  await page.getByRole('button', { name: 'History', exact: true }).click()
}
