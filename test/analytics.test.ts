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
