import { expect, test } from '@playwright/test'

/**
 * A review taller than the viewport must stay reachable from both ends at
 * 640 px and wider. With the overlay centering its content, the top of a tall
 * dialog sat above the scrollable area and could never be scrolled to.
 * Class names cannot prove that; layout can.
 */
for (const viewport of [
  { width: 320, height: 720 },
  { width: 640, height: 480 },
  { width: 900, height: 600 },
  { width: 1280, height: 720 },
]) {
  test(`a tall review keeps its header and footer reachable at ${viewport.width}x${viewport.height}`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport)
    await page.goto('/tall-confirm-proof', { waitUntil: 'domcontentloaded' })
    const dialog = page.locator('dialog[open]')
    await expect(dialog).toBeVisible()

    const section = dialog.locator('section[data-tx-confirm]')
    const label = section.getByText('Project owner', { exact: true })
    const labelSize = await label.evaluate(node => {
      // The grid item stretches with a wrapped value; measure the text itself.
      const text = document.createRange()
      text.selectNodeContents(node)
      return {
        height: text.getBoundingClientRect().height,
        lineHeight: parseFloat(getComputedStyle(node).lineHeight),
        whiteSpace: getComputedStyle(node).whiteSpace,
      }
    })
    expect(labelSize.whiteSpace).toBe('nowrap')
    expect(labelSize.height).toBeLessThanOrEqual(labelSize.lineHeight * 1.5)
    expect(await section.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true)
    const scroller = dialog
    const taller = await section.evaluate((node, height) => node.getBoundingClientRect().height > height, viewport.height)
    expect(taller, 'the proof content must be taller than the viewport').toBe(true)

    // At the top: the header is fully inside the viewport.
    await scroller.evaluate(node => { node.scrollTop = 0 })
    const header = await dialog.locator('header').first().boundingBox()
    expect(header!.y).toBeGreaterThanOrEqual(0)

    await page.screenshot({ path: testInfo.outputPath('modal-labels.png') })

    // At the bottom: the footer's confirm button is inside the viewport and clickable.
    await scroller.evaluate(node => { node.scrollTop = node.scrollHeight })
    const footer = await dialog.locator('footer').boundingBox()
    expect(footer!.y + footer!.height).toBeLessThanOrEqual(viewport.height)
    await expect(dialog.getByRole('button', { name: 'Try again' })).toBeInViewport()
  })
}

for (const width of [320, 1280]) {
  test(`direct confirmation keeps its artwork and status visible at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 720 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.goto('/tall-confirm-proof?receipt', { waitUntil: 'domcontentloaded' })
    const dialog = page.getByRole('dialog', { name: 'Confirm burn' })
    const art = dialog.locator('picture img')
    const status = dialog.getByText('Waiting for onchain confirmation', { exact: false })
    await expect(art).toBeInViewport()
    await expect(status).toBeInViewport()
    await expect.poll(() => art.evaluate(image => (image as HTMLImageElement).currentSrc)).toContain('orange-juice-yoyo-still.webp')
    const imageBox = (await art.boundingBox())!
    expect((await status.boundingBox())!.y).toBeGreaterThanOrEqual(imageBox.y + imageBox.height)
    await dialog.locator('section').screenshot({ path: testInfo.outputPath('direct-confirmation.png') })
  })
}

test('ERC-20 review shows the fourth signature and a separate pending payment', async ({ page }, testInfo) => {
  await page.goto('/tall-confirm-proof?signing', { waitUntil: 'domcontentloaded' })
  const dialog = page.getByRole('dialog', { name: 'Confirm ERC-20 deployment' })
  await expect(dialog.locator('li[data-state="complete"]')).toHaveCount(3)
  await expect(dialog.locator('li[aria-current="step"]')).toContainText('Optimism')
  await expect(dialog.locator('li').last()).toContainText('Network payment')
  await expect(dialog.getByRole('status')).toContainText('4/4')
  await dialog.locator('section').screenshot({ path: testInfo.outputPath('four-chain-signing.png') })
})

test('the pending ERC-20 deployment panel keeps the funding receipt and individual destinations visible', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 900, height: 900 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/tall-confirm-proof?pending', { waitUntil: 'domcontentloaded' })
  const panel = page.getByRole('dialog', { name: 'Confirm ERC-20 deployment' }).locator('section[data-tx-confirm]')
  const destinations = panel.getByRole('listitem')
  await expect(destinations.filter({ hasText: 'Deploy the ERC-20 on Ethereum' })).toContainText('Pending')
  await expect(destinations.filter({ hasText: 'Deploy the ERC-20 on Base' })).toContainText('Confirmed')
  await expect(destinations.filter({ hasText: 'Deploy the ERC-20 on Arbitrum' })).toContainText('Confirming')
  await expect(destinations.filter({ hasText: 'Deploy the ERC-20 on Optimism' })).toContainText('Pending')
  await expect(panel.getByRole('status')).toHaveCount(1)
  await expect(panel.getByRole('status')).toContainText('Payment confirmed on Ethereum.')
  const feeLink = panel.getByRole('link', { name: 'View payment on Ethereum' })
  await expect(feeLink).toHaveText('View transaction')
  await expect(feeLink).toHaveAttribute('href', /^https:\/\/etherscan\.io\/tx\/0x[\da-f]{64}$/)
  const artwork = panel.locator('img[src="/assets/orange-juice-yoyo.webp"]')
  await expect(artwork).toBeVisible()
  await expect.poll(() => artwork.evaluate(img => img instanceof HTMLImageElement && img.complete && img.naturalWidth > 0)).toBe(true)
  await panel.screenshot({ path: testInfo.outputPath('erc20-pending.png') })

  await panel.getByRole('link', { name: 'View reported transaction on Arbitrum' }).focus()
  await page.keyboard.press('Tab')
  await expect(feeLink).toBeFocused()

  const timing = await page.evaluate(async () => {
    const longTasks: number[] = []
    const observer = PerformanceObserver.supportedEntryTypes.includes('longtask')
      ? new PerformanceObserver(list => longTasks.push(...list.getEntries().map(entry => entry.duration)))
      : undefined
    observer?.observe({ type: 'longtask' })
    const frames = new Set<number>()
    const tick = () => new Promise<void>(resolve => requestAnimationFrame(time => { frames.add(time); resolve() }))
    const timer = new Promise<boolean>(resolve => setTimeout(() => resolve(true), 0))
    await tick()
    await tick()
    await tick()
    longTasks.push(...(observer?.takeRecords() ?? []).map(entry => entry.duration))
    observer?.disconnect()
    return { frames: frames.size, timerRan: await timer, longTasksMs: longTasks }
  })
  expect(timing.frames).toBe(3)
  expect(timing.timerRan).toBe(true)
  await testInfo.attach('pending-panel-timing.json', { contentType: 'application/json', body: JSON.stringify(timing) })
})
