import { expect, test } from '@playwright/test'

const actor = '0x2222222222222222222222222222222222222222'
const emptyEvents = Object.fromEntries([
  'payEvent', 'cashOutTokensEvent', 'bridgeToOutboxEvent', 'projectCreateEvent', 'addToBalanceEvent',
  'mintTokensEvent', 'sendPayoutsEvent', 'sendReservedTokensToSplitsEvent', 'sendPayoutToSplitEvent',
  'sendReservedTokensToSplitEvent', 'autoIssueEvent', 'borrowLoanEvent', 'repayLoanEvent',
  'liquidateLoanEvent', 'mintNftEvent', 'deployErc20Event', 'setUriEvent', 'projectTransferEvent',
  'operatorPermissionsSetEvent', 'rulesetQueuedEvent', 'addNftTierEvent', 'removeNftTierEvent',
  'swapEvent', 'buybackPoolEvent', 'bridgeClaimEvent',
].map(key => [key, null]))

const events = [1, 8453, 42161, 10].map((chainId, index) => ({
  ...emptyEvents, id: `filter-${chainId}`, chainId, projectId: 1, from: actor,
  timestamp: 1_800_000_004 - index, txHash: `0x${String(index + 1).repeat(64)}`,
  ...(index === 1 ? { setUriEvent: { uri: 'ipfs://fixture', caller: actor, from: actor } } : { projectCreateEvent: { from: actor } }),
}))

for (const width of [390, 1280]) {
  test(`filters the activity feed by one chain at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 })
    await page.route('**/api/bendystraw/*/query', async route => {
      const { variables } = route.request().postDataJSON()
      if (variables?.projectId === 1 && variables?.limit === 250 && variables?.offset === 0) {
        return route.fulfill({ json: { data: { activityEvents: { items: events, totalCount: events.length } } } })
      }
      return route.continue()
    })
    await page.goto('/eth:1')
    if (width < 800) {
      // A tap before hydration is lost; retry until the tab reports itself selected.
      const activityTab = page.getByRole('tab', { name: 'Latest', exact: true })
      await expect(async () => {
        await activityTab.click()
        await expect(activityTab).toHaveAttribute('aria-selected', 'true', { timeout: 1_000 })
      }).toPass()
    }
    if (width < 800) {
      await expect(page.getByRole('heading', { name: 'Latest' })).toBeHidden()
    } else {
      await expect(page.getByRole('heading', { name: 'Latest' })).toBeVisible()
    }
    // Advance the real feed's first polling window after its initial server-rendered page.
    await page.clock.setFixedTime(new Date(Date.now() + 60_000))
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    const trigger = page.locator('summary[aria-label^="Chain:"]')
    await expect(trigger).toHaveAttribute('aria-label', 'Chain: All chains')
    await expect(trigger.locator('img')).toHaveCount(4)
    await trigger.evaluate(element => element.scrollIntoView({ block: 'center' }))
    await trigger.click()
    const group = page.getByRole('group', { name: 'Filter activity by chain' })
    await expect(group.getByRole('button', { pressed: true })).toHaveText('All chains')
    const logos = group.locator('img')
    await expect(logos).toHaveCount(4)
    await expect.poll(() => logos.evaluateAll(images => images.every(image => image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0))).toBe(true)
    await expect(group.getByRole('button', { name: 'Optimism', exact: true })).toBeInViewport()
    const screenshot = testInfo.outputPath(`chain-filter-${width}.png`)
    await page.screenshot({ path: screenshot, animations: 'disabled' })
    await testInfo.attach(`chain-filter-${width}`, { path: screenshot, contentType: 'image/png' })
    await group.getByRole('button', { name: 'Ethereum', exact: true }).focus()
    await page.keyboard.press('ArrowDown')
    await expect(group.getByRole('button', { name: 'Base', exact: true })).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(trigger).toBeFocused()
    await expect(trigger).toHaveText('Base')
    await expect(trigger.locator('img')).toHaveCount(1)
    await expect(group).toBeHidden()
    await expect(page.getByText('created the project', { exact: false })).toHaveCount(0)
    await trigger.click()
    await expect(group.getByRole('button', { pressed: true })).toHaveText('Base')
    await page.keyboard.press('Escape')
    await expect(trigger).toBeFocused()
    await expect(group).toBeHidden()
    await trigger.click()
    if (width < 800) {
      await page.getByRole('tab', { name: 'Latest', exact: true }).click()
    } else {
      await page.getByRole('heading', { name: 'Latest' }).click()
    }
    await expect(group).toBeHidden()
    await trigger.click()
    await group.getByRole('button', { name: 'All chains' }).click()
    await expect(trigger).toHaveAttribute('aria-label', 'Chain: All chains')
    await expect(trigger.locator('img')).toHaveCount(4)
    await expect(page.getByText('created the project', { exact: false }).first()).toBeVisible()
    if (width === 1280) {
      // Give the fixture a tall details column without depending on a specific project's metadata.
      const feed = page.getByRole('heading', { name: 'Latest' }).locator('../..').locator(':scope > ul')
      const right = page.locator('aside + div').filter({ has: page.getByRole('tablist', { name: 'Project sections' }) })
      const before = await feed.evaluate(list => list.clientHeight)
      const closedHeight = await right.evaluate(column => column.getBoundingClientRect().height)
      await right.evaluate((column, height) => { column.style.minHeight = height + 'px' }, closedHeight + 900)
      await expect.poll(() => feed.evaluate(list => list.clientHeight)).toBeGreaterThanOrEqual(before + 899)
      await right.evaluate(column => { column.style.minHeight = '' })
      await expect.poll(() => feed.evaluate(list => list.clientHeight)).toBeLessThanOrEqual(before + 1)
    }
  })
}
