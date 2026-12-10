import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { zeroAddress } from 'viem'
import { ActivityList, combinedActivityParts, mergeCrossChainGroups } from '@/components/ActivityList'
import type { BsActivityEvent } from '@/lib/bendystraw'

vi.mock('@/providers/Providers', () => ({ wagmiConfig: {}, SUPPORTED_CHAINS: [] }))
vi.mock('@/hooks/useEnsName', () => ({ useEnsName: () => ({ data: null }) }))
vi.mock('@/hooks/useProjectTokenUnit', () => ({ useProjectTokenUnit: () => 'TOK' }))

// Indexed SendPayoutToSplit (log 21) and SendPayouts (log 23) from the Ethereum SOS receipt.
const sender = '0x823b92d6a4b2aed4b15675c7917c9f922ea8adad'
const beneficiary = '0x4dc161ef837ff1c4485b08ddfcdb182f2157be18'
const base = {
  chainId: 1, projectId: 13, timestamp: 1796933651, from: sender,
  txHash: '0x8eecf731fa31bf87d5ae69ad63a46835e08ef78873b4786308da13de4a789f9f',
  cashOutTokensEvent: null, payEvent: null,
}
const payment = {
  token: '0x000000000000000000000000000000000000eeee', tokenSymbol: 'ETH', decimals: 18,
  amount: '20000000000000000', caller: sender, from: sender,
}
const total = {
  ...base, id: 'total', sendPayoutsEvent: {
    ...payment, amountPaidOut: payment.amount, amountPaidOutUsd: '29514792175800000000', fee: '500000000000000',
  },
} as BsActivityEvent
const receipt = {
  ...payment, amountUsd: '29514792175800000000', netAmount: '19500000000000000',
  hook: zeroAddress, splitProjectId: 0, beneficiary,
}
function split(overrides: Partial<NonNullable<BsActivityEvent['sendPayoutToSplitEvent']>> = {}, id = 'split') {
  return { ...base, id, sendPayoutToSplitEvent: { ...receipt, ...overrides } } as BsActivityEvent
}
function row(events: BsActivityEvent[]) {
  return renderToStaticMarkup(<ActivityList chainId={1} projectId={13} events={events} />)
}

describe('payout activity', () => {
  it('shows the recorded total, fee and actual split delivery in the SOS transaction', () => {
    const html = row([split(), total])
    expect(html).toContain('0.02 ETH')
    expect(html).toContain('0.0005 ETH fee')
    expect(html).toContain('sent 0.0195 ETH to')
    expect(html).toContain(`href="/account/${beneficiary}"`)
    expect(html).not.toContain(sender)
    expect(mergeCrossChainGroups([[total, split()], [total, split()].map(e => ({ ...e, chainId: 8453 }))])).toHaveLength(2)
  })

  it('keeps net deliveries separate and respects hook and project precedence', () => {
    const html = row([
      total, split({ hook: beneficiary, splitProjectId: 12, beneficiary: sender, netAmount: '4000000000000000' }),
      split({ splitProjectId: 8, beneficiary: sender, netAmount: '5000000000000000' }, 'project'),
    ])
    expect(html).toContain('sent 0.004 ETH to hook')
    expect(html).toContain(`/address/${beneficiary}`)
    expect(html).not.toContain('project #12')
    expect(html).toContain('sent 0.005 ETH to')
    expect(html).toContain('href="/eth:8"')
    expect(html).not.toContain(sender)
  })

  it('totals batched payouts without adding their split receipts twice', () => {
    const totals = combinedActivityParts([total, { ...total, id: 'second' }, split()], 'TOK')
    expect(totals.amountRaw).toBe('40000000000000000')
    expect(totals.amountAsset?.tokenSymbol).toBe('ETH')
    const receipts = combinedActivityParts([split(), split({}, 'second split')], 'TOK')
    expect(receipts.amountRaw).toBe('39000000000000000')
    expect(receipts.amountUsd).toBeUndefined()
  })

  it('uses the terminal caller only for an explicit zero-address direct split', () => {
    expect(row([split({ beneficiary: zeroAddress, caller: beneficiary })])).toContain(`/account/${beneficiary}`)
    for (const event of [
      total, split({ hook: undefined }), split({ netAmount: undefined }), split({ netAmount: '0' }),
      split({ beneficiary: zeroAddress, caller: undefined }),
    ]) {
      const html = row([event])
      expect(html).not.toContain('/account/')
      const summary = combinedActivityParts([event], 'TOK')
      expect(summary.actor).toBe('')
      expect(summary.attribution).toBeNull()
    }
    expect(row([split({ netAmount: '0' })])).toContain('no funds delivered')
  })
})
