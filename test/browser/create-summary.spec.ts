import { expect, test } from '@playwright/test'
import { simpleLaunchPlan } from '../support/launch-plan'

for (const width of [320, 1280]) {
  test(`launch modal keeps separate labels and left-aligns all values at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 })
    const chains = [11155111, 11155420, 421614, 84532]
    const plan = simpleLaunchPlan(chains, '0x1111111111111111111111111111111111111111')
    plan.projectName = 'Frozen launch'
    const session = JSON.stringify({
      salt: `0x${'12'.repeat(32)}`, transport: 'direct', projectUri: 'ipfs://QmModalAlignment',
      store: plan.store, plans: Object.fromEntries(chains.map(chainId => [chainId, plan])),
      chains, statuses: Object.fromEntries(chains.map(chainId => [chainId, { phase: 'failed' }])),
      createdAt: 1_800_000_000_000,
    }, (_key, value) => typeof value === 'bigint' ? `${value}#bigint` : value)
    await page.addInitScript(({ chains, session }) => {
      localStorage.setItem('jbm-create-draft', JSON.stringify({
        v: 1, flavor: 'simple', name: 'Editable draft', owner: '', authorityMode: 'existing',
        accepts: ['eth'], chains, stages: [{}],
      }))
      localStorage.setItem('jbm-launch-pending-v1', session)
    }, { chains, session })
    await page.goto('/create')
    const dialog = page.getByRole('dialog', { name: 'Confirm launch' })
    await expect(dialog).toBeVisible()
    const group = dialog.getByText('Same on every chain', { exact: true })
    await expect(group).toBeVisible()
    const grid = group.locator('..')
    const rows = await grid.evaluate(node => Array.from(node.children).filter((_, index) => index % 2 === 0).map(label => {
      const value = label.nextElementSibling!
      const text = document.createRange()
      text.selectNodeContents(label)
      return {
        label: label.textContent,
        value: value.textContent,
        valueX: value.getBoundingClientRect().x,
        valueAlign: getComputedStyle(value).textAlign,
        labelHeight: text.getBoundingClientRect().height,
        lineHeight: parseFloat(getComputedStyle(label).lineHeight),
        labelWhiteSpace: getComputedStyle(label).whiteSpace,
      }
    }))
    expect(rows.map(row => row.label)).toEqual(['Project', 'Same on every chain'])
    expect(rows[0].value).toBe('Frozen launch')
    expect(rows[1].value).toContain('Ruleset #1')
    expect(rows[1].value).toContain('Issues 10000 tokens per ETH')
    expect(rows[1].value).toContain('0x1111111111111111111111111111111111111111')
    expect(rows[1].value).toContain('Collection Launch (TEST), priced in ETH')
    for (const chain of ['Sepolia', 'Optimism Sepolia', 'Arbitrum Sepolia', 'Base Sepolia']) {
      expect(rows[1].value).toContain(chain)
    }
    for (const row of rows) {
      expect(['left', 'start']).toContain(row.valueAlign)
      expect(row.valueX, row.label ?? '').toBeCloseTo(rows[0].valueX, 0)
      expect(row.labelWhiteSpace).toBe('nowrap')
      expect(row.labelHeight, row.label ?? '').toBeLessThanOrEqual(row.lineHeight * 1.5)
    }
    expect(await dialog.locator('[data-tx-confirm]').evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true)
    await page.screenshot({ path: testInfo.outputPath('modal-left-aligned.png') })
  })

  test(`launch summary aligns values and reveals creation fees at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 })
    await page.addInitScript(() => {
      localStorage.setItem('jbm-create-draft', JSON.stringify({
        v: 1, flavor: 'project', name: 'Launch summary', owner: '', authorityMode: 'existing',
        accepts: ['eth'], chains: [11155111, 11155420, 421614, 84532],
        stages: [{ durationValue: '86400', issuanceRate: '10000', cutPct: '10' }],
        afterMode: 'terminal',
      }))
    })
    await page.goto('/create')
    await expect(page.locator('[data-create-ready="true"]')).toBeVisible()
    await page.getByRole('navigation', { name: 'Create steps' }).getByRole('button', { name: 'Launch', exact: true }).click()
    const rows = page.locator('dl[aria-label="Launch summary"]')
    await expect(rows).toBeVisible()
    const columns = await rows.evaluate(node => Array.from(node.children).map(row => {
      const label = row.querySelector('dt')!
      const value = row.querySelector('dd')!
      return {
        label: label.textContent,
        labelHeight: label.getBoundingClientRect().height,
        lineHeight: parseFloat(getComputedStyle(label).lineHeight),
        labelBottom: label.getBoundingClientRect().bottom,
        valueTop: value.getBoundingClientRect().top,
        valueX: value.getBoundingClientRect().x,
        valueAlign: getComputedStyle(value).textAlign,
      }
    }))
    expect(columns.some(row => row.label?.includes('Ruleset #1'))).toBe(true)
    for (const column of columns) {
      expect(column.labelHeight, column.label ?? '').toBeLessThanOrEqual(column.lineHeight + 1)
      expect(column.valueX, column.label ?? '').toBeCloseTo(columns[0].valueX, 0)
      // Each key is a header over its value.
      expect(column.valueTop, column.label ?? '').toBeGreaterThanOrEqual(column.labelBottom - 1)
      expect(['left', 'start']).toContain(column.valueAlign)
    }
    await page.locator('[data-launch-audit] summary', { hasText: 'Full terms' }).click()
    await expect(page.locator('[data-launch-terms]')).toContainText('Issues 10000 tokens per ETH')
    await page.locator('[data-launch-audit]').scrollIntoViewIfNeeded()
    const fees = rows.locator('details')
    await expect(fees).not.toHaveAttribute('open', '')
    await expect(fees.locator('summary')).toContainText('ETH')
    await expect(fees.getByText('Optimism Sepolia', { exact: true })).toBeHidden()
    await rows.screenshot({ path: testInfo.outputPath('summary-collapsed.png') })
    await fees.locator('summary').click()
    await expect(fees).toHaveAttribute('open', '')
    await expect(fees.getByText('Optimism Sepolia', { exact: true })).toBeVisible()
    await expect(fees.locator('dd')).toHaveCount(4)
    for (const amount of await fees.locator('dd').all()) {
      await expect(amount).toHaveText(/\d.*(?:SepETH|OPSepETH|ArbSepETH|BaseSepETH)/)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
    await rows.screenshot({ path: testInfo.outputPath('summary-expanded.png') })
  })
}
