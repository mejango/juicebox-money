import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/hooks/useEnsName', () => ({ useEnsName: () => ({ data: null }) }))

import { newDraftSplit, SplitsEditor, type DraftSplit } from '@/components/create/SplitsEditor'

const WALLET = '0x1111111111111111111111111111111111111111'
const OTHER = '0x2222222222222222222222222222222222222222'
const render = (splits: DraftSplit[], props: Partial<Parameters<typeof SplitsEditor>[0]> = {}) =>
  renderToStaticMarkup(
    <SplitsEditor splits={splits} onChange={() => {}} disabled={false} bucketLabel="payouts" chainIds={[8453]} {...props} />,
  )

describe('values the launch reads stay on screen', () => {
  it('shows a per-chain recipient for the one selected chain, and none for an unselected chain', () => {
    const row = { ...newDraftSplit(), value: '100', recipient: WALLET }
    expect(render([{ ...row, perChain: { 8453: OTHER } }])).toContain('Same on every chain')
    expect(render([{ ...row, perChain: { 8453: OTHER } }])).toContain(OTHER)
    expect(render([{ ...row, perChain: { 1: OTHER } }])).not.toContain('Same on every chain')
    expect(render([row])).not.toContain('Set per chain')
  })

  it('shows a set lock where locks are not offered', () => {
    const row = { ...newDraftSplit(), value: '100', recipient: WALLET }
    expect(render([row])).not.toContain('Lock until')
    expect(render([{ ...row, lockedUntil: '2030-01-01T00:00' }])).toContain('Lock until')
  })

  it('shows per-chain amounts and loaded riders on hook rows', () => {
    const hook = { ...newDraftSplit(), kind: 'hook' as const, hookKind: 'fundmarket' as const, value: '10' }
    const amounts = render([{ ...hook, perChainAmount: { 8453: '1' } }], { mode: 'amount', amountLabel: 'ETH', allowFundMarket: true })
    expect(amounts).toContain('Amount on Base')
    expect(render([{ ...hook, projectId: '7' }], { allowFundMarket: true })).toContain('project #7')
    expect(render([hook], { allowFundMarket: true })).not.toContain('Loaded with')
  })

  it('names who gets the share no row claims', () => {
    const remainderTo = { name: 'Project owner', detail: WALLET }
    const row = { ...newDraftSplit(), value: '30', recipient: OTHER }
    expect(render([], { remainderTo })).toMatch(/>100%.*Project owner.*0x1111/)
    expect(render([row], { remainderTo })).toMatch(/>70%.*Project owner/)
    expect(render([{ ...row, value: '100' }], { remainderTo })).not.toContain('Project owner')
    expect(render([], { remainderTo, mode: 'amount' })).not.toContain('Project owner')
  })
})
