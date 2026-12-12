// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { setAnalyticsPage, track } from '@/lib/analytics'

afterEach(() => {
  setAnalyticsPage(null)
  delete window.plausible
})

it('does nothing before Plausible loads or where it is left out', () => {
  expect(() => track('Pay Clicked')).not.toThrow()
})

it("adds the open project's campaign to every event, and drops it when the page closes", () => {
  const plausible = vi.fn()
  window.plausible = plausible
  setAnalyticsPage({ project: 'eth:13', flavor: 'custom' })
  track('Pay Clicked', { chain: 'Base' })
  expect(plausible).toHaveBeenLastCalledWith('Pay Clicked', { props: { project: 'eth:13', flavor: 'custom', chain: 'Base' } })
  setAnalyticsPage(null)
  track('Sign In Opened')
  expect(plausible).toHaveBeenLastCalledWith('Sign In Opened', { props: {} })
})

it("names an onchain action by its main call's function, or its selector when unnamed", async () => {
  const { trackOnchainAction } = await import('@/lib/analytics')
  const plausible = vi.fn()
  window.plausible = plausible
  trackOnchainAction([
    { chainId: 1, functionName: 'approve', data: '0x095ea7b3' },
    { chainId: 1, functionName: 'queueRulesetsOf', data: '0x12345678' },
    { chainId: 8453, functionName: 'queueRulesetsOf', data: '0x12345678' },
  ], 'done')
  expect(plausible).toHaveBeenLastCalledWith('Onchain Action', { props: { action: 'queueRulesetsOf', status: 'done', chains: 2 } })
  trackOnchainAction([{ chainId: 1, data: '0xabcdef0123' }], 'failed')
  expect(plausible).toHaveBeenLastCalledWith('Onchain Action', { props: { action: '0xabcdef01', status: 'failed', chains: 1 } })
})
