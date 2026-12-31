import type { Page } from '@playwright/test'

export async function openHistory(page: Page) {
  const advanced = page.locator('nav details')
  if (!await advanced.evaluate((el: HTMLDetailsElement) => el.open))
    await advanced.locator('summary').click()
  await page.getByRole('button', { name: 'History', exact: true }).click()
}
