import assert from 'node:assert/strict'

export async function run(page, ctx) {
  assert.equal(new URL(page.url()).hash, '')
  await page.getByLabel('Test seed').fill(ctx.seed)
  await page.getByRole('button', { name: 'Connect' }).click()
  await page.getByText('Unlocked', { exact: true }).waitFor()
  await ctx.screenshot()
  await page.getByRole('button', { name: 'Lock' }).click()
  await page.getByText('Locked', { exact: true }).waitFor()
}
