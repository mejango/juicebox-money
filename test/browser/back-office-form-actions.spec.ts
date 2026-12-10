import { expect, test, type Locator, type TestInfo } from '@playwright/test'

async function checkAction(button: Locator, field: Locator, height: number, info: TestInfo) {
  const fieldBox = await field.boundingBox()
  expect(fieldBox).not.toBeNull()
  const action = await button.evaluate(node => {
    const box = node.getBoundingClientRect()
    const text = document.createRange()
    text.selectNodeContents(node)
    return { width: box.width, height: box.height, right: box.right, textWidth: text.getBoundingClientRect().width }
  })
  const rightInset = fieldBox!.x + fieldBox!.width - action.right
  info.annotations.push({ type: 'action bounds', description: JSON.stringify({ label: await button.innerText(), ...action, rightInset }) })
  expect(Math.abs(rightInset)).toBeLessThanOrEqual(1)
  expect(action.height).toBe(height)
  expect(action.width - action.textWidth).toBeLessThanOrEqual(40)
}

async function captureForm(info: TestInfo, name: string, button: Locator) {
  const path = info.outputPath(`${name}.png`)
  // Keep the sticky site navigation out of a screenshot cropped to the editor.
  await button.locator('../..').screenshot({ path, style: 'header.sticky { position: static !important; }' })
  await info.attach(name, { path, contentType: 'image/png' })
}

for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
  test(`project metadata and token actions fit their text and align right at ${viewport.width}px`, async ({ page }, info) => {
    await page.setViewportSize(viewport)
    await page.goto('/eth:1#operator')
    await page.getByRole('button', { name: 'Edit project', exact: true }).click()
    const name = page.getByRole('textbox', { name: /^Name\b/ })
    await name.fill('Juicebox SOS')
    await page.getByLabel('Tagline').fill("Help, we've been Glamsterdamned")
    await page.evaluate(() => document.fonts.ready)
    const save = page.getByRole('button', { name: 'Save project details' })
    const height = viewport.width < 640 ? 44 : 36
    await checkAction(save, name, height, info)
    await captureForm(info, 'project-metadata', save)
    await page.getByRole('button', { name: 'Deploy ERC-20 token', exact: true }).click()
    const symbol = page.getByRole('textbox', { name: /^Symbol\b/ })
    await page.getByRole('textbox', { name: /^Token name\b/ }).fill('Glamsterdamned')
    await symbol.fill('GLAMSTERDAMNED')
    await expect(symbol).toHaveValue('GLAMSTERDAMNED')
    const deploy = page.getByRole('button', { name: 'Deploy ERC-20 token', exact: true })
    await checkAction(deploy, symbol, height, info)
    await captureForm(info, 'project-token', deploy)
  })
}
