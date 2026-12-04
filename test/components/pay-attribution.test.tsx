import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('next/image', () => ({
  default: () => null,
}))
vi.mock('wagmi', () => ({
  useReadContract: () => ({ data: undefined }),
}))
vi.mock('@/providers/Providers', () => ({ wagmiConfig: {}, SUPPORTED_CHAINS: [] }))
vi.mock('@/hooks/useEnsName', () => ({
  useEnsName: () => ({ data: null }),
}))
vi.mock('@/hooks/useProjectTokenUnit', () => ({
  useProjectTokenUnit: () => 'TOK',
}))
// A chain-scoped router table: known on Base, absent on mainnet.
vi.mock('@/lib/rollout-addresses', () => ({
  knownPaymentRouterEntries: (chainId: number) =>
    chainId === 8453 ? ['0xE2c259B2FcFd2d57ebCDa9B3D2D10BdB1B2cD977'] : [],
}))

import { ActivityList, combinedActivityParts, mergeCrossChainGroups } from '@/components/ActivityList'
import { payAttribution, payPayer } from '@/lib/pay-attribution'
import type { BsActivityEvent } from '@/lib/bendystraw'

const ALICE = `0x${'aa'.repeat(20)}`
const BOB = `0x${'bb'.repeat(20)}`
const ROUTER = '0xe2c259b2fcfd2d57ebcda9b3d2d10bdb1b2cd977'
const ONE = (10n ** 18n).toString()
const ordinary = { feeFromProject: null, distributionFromProjectId: null }

function payEvent(
  overrides: Partial<NonNullable<BsActivityEvent['payEvent']>> & { from?: string; id?: string },
): BsActivityEvent {
  const { from, id, ...pay } = overrides
  return {
    id: id ?? 'pay',
    chainId: 8453,
    projectId: 6,
    timestamp: 1_700_000_000,
    from: from ?? ALICE,
    txHash: '0xtx',
    cashOutTokensEvent: null,
    payEvent: {
      ...ordinary,
      amount: '1000000',
      amountUsd: null,
      beneficiary: ALICE,
      memo: null,
      newlyIssuedTokenCount: ONE,
      caller: ALICE,
      ...pay,
    },
  } as BsActivityEvent
}

const text = (parts: { attribution?: unknown }) =>
  renderToStaticMarkup(<>{parts.attribution as React.ReactNode}</>).replace(/<[^>]*>/g, '')
const markup = (parts: { attribution?: unknown }) =>
  renderToStaticMarkup(<>{parts.attribution as React.ReactNode}</>)

describe('payPayer', () => {
  it('claims a payer only when the caller is the transaction origin, case-insensitively', () => {
    expect(payPayer({ ...ordinary, caller: ALICE.toUpperCase().replace('0X', '0x') }, ALICE, 1)).toEqual({
      kind: 'payer',
      address: ALICE.toUpperCase().replace('0X', '0x'),
    })
    expect(payPayer({ caller: ALICE }, BOB, 1)).toEqual({ kind: 'via', address: ALICE })
    expect(payPayer({ caller: ALICE }, undefined, 1)).toEqual({ kind: 'via', address: ALICE })
    expect(payPayer({ caller: ALICE }, ALICE, 1)).toEqual({ kind: 'via', address: ALICE })
  })

  it('names the project that funded a fee or distribution', () => {
    expect(payPayer({ caller: ALICE, feeFromProject: 3 }, ALICE, 1)).toEqual({ kind: 'project', projectId: 3 })
    expect(payPayer({ caller: ALICE, distributionFromProjectId: '7' }, ALICE, 1)).toEqual({ kind: 'project', projectId: 7 })
    expect(payPayer({ caller: ALICE, feeFromProject: '1e2' }, ALICE, 1)).toBeNull()
    // Zero and null markers do not make a pay project-funded.
    expect(payPayer({ caller: ALICE, feeFromProject: 0, distributionFromProjectId: null }, ALICE, 1))
      .toEqual({ kind: 'payer', address: ALICE })
  })

  it('treats a missing, malformed, or zero caller as unknown', () => {
    expect(payPayer({}, ALICE, 1)).toBeNull()
    expect(payPayer({ caller: 'not-an-address' }, ALICE, 1)).toBeNull()
    expect(payPayer({ caller: `0x${'0'.repeat(40)}` }, ALICE, 1)).toBeNull()
  })

  it('recognizes a known router only on its own chain', () => {
    expect(payPayer({ caller: ROUTER }, BOB, 8453)).toEqual({ kind: 'router', address: ROUTER })
    expect(payPayer({ caller: ROUTER }, BOB, 1)).toEqual({ kind: 'via', address: ROUTER })
  })
})

describe('payAttribution', () => {
  it('skips the recipient clause when the proven payer is the beneficiary', () => {
    const { payer, tokensTo } = payAttribution(
      [{ pay: { ...ordinary, caller: ALICE, beneficiary: ALICE.toUpperCase().replace('0X', '0x'), newlyIssuedTokenCount: ONE }, from: ALICE }],
      [],
      1,
    )
    expect(payer?.kind).toBe('payer')
    expect(tokensTo).toBeNull()
  })

  it('names tokens to a recipient only when tokens were actually minted', () => {
    const gift = { ...ordinary, caller: ALICE, beneficiary: BOB, newlyIssuedTokenCount: ONE }
    expect(payAttribution([{ pay: gift, from: ALICE }], [], 1).tokensTo).toBe(BOB)
    const zero = { ...gift, newlyIssuedTokenCount: '0' }
    expect(payAttribution([{ pay: zero, from: ALICE }], [], 1).tokensTo).toBeNull()
    expect(payAttribution([{ pay: { ...gift, newlyIssuedTokenCount: 'garbage' } }].map(p => ({ ...p, from: ALICE })), [], 1).tokensTo).toBeNull()
    // The buyback shape: a zero-issuance pay whose remint proves the recipient.
    expect(
      payAttribution([{ pay: zero, from: ALICE }], [{ beneficiary: BOB, count: ONE }], 1).tokensTo,
    ).toBe(BOB)
    // A remint to someone else proves nothing about this beneficiary.
    expect(
      payAttribution([{ pay: zero, from: ALICE }], [{ beneficiary: ALICE, count: ONE }], 1).tokensTo,
    ).toBeNull()
  })

  it('keeps grouped pays honest: no single recipient or payer unless they all agree', () => {
    const toBob = { ...ordinary, caller: ALICE, beneficiary: BOB, newlyIssuedTokenCount: ONE }
    const toAlice = { ...ordinary, caller: ALICE, beneficiary: ALICE, newlyIssuedTokenCount: ONE }
    const heterogeneous = payAttribution(
      [{ pay: toBob, from: ALICE }, { pay: toAlice, from: ALICE }],
      [],
      1,
    )
    expect(heterogeneous.payer).toEqual({ kind: 'payer', address: ALICE })
    expect(heterogeneous.tokensTo).toBeNull()
    const agreeing = payAttribution(
      [{ pay: toBob, from: ALICE }, { pay: { ...toBob }, from: ALICE }],
      [],
      1,
    )
    expect(agreeing.tokensTo).toBe(BOB)
    const mixedPayers = payAttribution(
      [{ pay: toBob, from: ALICE }, { pay: { ...toBob, caller: BOB }, from: ALICE }],
      [],
      1,
    )
    expect(mixedPayers.payer).toBeNull()
    expect(mixedPayers.tokensTo).toBe(BOB)
  })
})

describe('combinedActivityParts attribution line', () => {
  it('reads "Paid by Alice" for a direct self-beneficiary pay, linking the wallet', () => {
    const parts = combinedActivityParts([payEvent({})], 'TOK')
    expect(text(parts)).toBe('Paid by 0xaaaa…aaaa')
    expect(markup(parts)).toContain(`/account/${ALICE}`)
  })

  it('reads "Paid by Alice, tokens to Bob" for a gift, linking both wallets', () => {
    const parts = combinedActivityParts([payEvent({ beneficiary: BOB })], 'TOK')
    expect(text(parts)).toBe('Paid by 0xaaaa…aaaa, tokens to 0xbbbb…bbbb')
    expect(markup(parts)).toContain(`/account/${ALICE}`)
    expect(markup(parts)).toContain(`/account/${BOB}`)
  })

  it('reads "Via Juicebox Router, tokens to Bob" for a known router, linking the router', () => {
    const parts = combinedActivityParts(
      [payEvent({ caller: ROUTER, beneficiary: BOB, from: ALICE })],
      'TOK',
    )
    expect(text(parts)).toBe('Via Juicebox Router, tokens to 0xbbbb…bbbb')
    expect(markup(parts)).toContain(ROUTER)
    // The same caller off its chain is only a neutral intermediary.
    const offChain = combinedActivityParts(
      [{ ...payEvent({ caller: ROUTER, beneficiary: BOB, from: ALICE }), chainId: 1 } as BsActivityEvent],
      'TOK',
    )
    expect(text(offChain)).toBe('Via 0xe2c2…d977, tokens to 0xbbbb…bbbb')
  })

  it('never names a differing caller or transaction origin as the donor', () => {
    const relayed = combinedActivityParts(
      [payEvent({ caller: BOB, beneficiary: ALICE, from: ALICE })],
      'TOK',
    )
    expect(text(relayed)).toBe('Via 0xbbbb…bbbb, tokens to 0xaaaa…aaaa')
    expect(text(relayed)).not.toContain('Paid by')
  })

  it('links the funding project for fees and distributions and leaves a missing caller unnamed', () => {
    const fee = combinedActivityParts([payEvent({ feeFromProject: 3, beneficiary: BOB })], 'TOK')
    expect(text(fee)).toBe('Paid by project #3, tokens to 0xbbbb…bbbb')
    expect(markup(fee)).toContain('href="/base:3"')
    const split = combinedActivityParts(
      [payEvent({ distributionFromProjectId: 7, beneficiary: BOB })],
      'TOK',
    )
    expect(text(split)).toBe('Paid by project #7, tokens to 0xbbbb…bbbb')
    const cached = combinedActivityParts([payEvent({ caller: undefined, beneficiary: BOB })], 'TOK')
    expect(text(cached)).toBe('Tokens to 0xbbbb…bbbb')
  })

  it('labels only the beneficiary for a zero-issuance payment with no known caller', () => {
    const parts = combinedActivityParts(
      [payEvent({ caller: undefined, beneficiary: BOB, newlyIssuedTokenCount: '0' })],
      'TOK',
    )
    expect(text(parts)).toBe('Beneficiary 0xbbbb…bbbb')
    // Non-pay rows keep their own actor handling.
    const cashOut = combinedActivityParts(
      [
        {
          id: 'c',
          chainId: 8453,
          projectId: 6,
          timestamp: 1,
          from: ALICE,
          txHash: '0xtx',
          payEvent: null,
          cashOutTokensEvent: {
            cashOutCount: ONE,
            reclaimAmount: '1',
            reclaimAmountUsd: null,
            beneficiary: ALICE,
          },
        } as BsActivityEvent,
      ],
      'TOK',
    )
    expect(cashOut.attribution).toBeUndefined()
  })

  it('keeps two chains separate when matching amounts and recipients used different payment routes', () => {
    const base = payEvent({ beneficiary: BOB })
    const ethereum = { ...base, chainId: 1, payEvent: { ...base.payEvent!, caller: ROUTER } }
    expect(mergeCrossChainGroups([[base], [ethereum]])).toHaveLength(2)
    const baseRouter = { ...base, payEvent: { ...base.payEvent!, caller: ROUTER } }
    expect(mergeCrossChainGroups([[baseRouter], [ethereum]])).toHaveLength(2)
  })

  it('names a zero-issuance beneficiary and upgrades the label only for a matching buyback remint', () => {
    const pay = payEvent({ beneficiary: BOB, newlyIssuedTokenCount: '0' })
    const remint = { ...pay, id: 'mint', payEvent: null, mintTokensEvent: { beneficiary: BOB, beneficiaryTokenCount: ONE } } as BsActivityEvent
    const swap = { ...pay, id: 'swap', payEvent: null, swapEvent: { direction: 'buy', projectTokenAmount: ONE, caller: ROUTER } } as BsActivityEvent
    expect(text(combinedActivityParts([pay], 'TOK'))).toBe('Paid by 0xaaaa…aaaa, beneficiary 0xbbbb…bbbb')
    expect(text(combinedActivityParts([pay, remint], 'TOK'))).toContain(', beneficiary ')
    expect(text(combinedActivityParts([pay, remint, { ...swap, swapEvent: { ...swap.swapEvent!, projectTokenAmount: '2' } }], 'TOK'))).toContain(', beneficiary ')
    expect(text(combinedActivityParts([pay, remint, swap], 'TOK'))).toContain(', tokens to ')
  })

  it('keeps the memo and still issues tokens in the row fragments', () => {
    const parts = combinedActivityParts(
      [payEvent({ beneficiary: BOB, memo: 'gm' })],
      'TOK',
    )
    expect(parts.memo).toBe('gm')
    expect(renderToStaticMarkup(<>{parts.action}</>)).toContain('from issuance')
  })
})

describe('project feed row', () => {
  it('keeps both account links on a wrapping attribution line', () => {
    const html = renderToStaticMarkup(
      <ActivityList events={[payEvent({ beneficiary: BOB })]} chainId={8453 as never} projectId={6} />,
    )
    const line = html.match(/<p[^>]*>Paid by .*?<\/p>/)?.[0]
    expect(line).toContain(`href="/account/${ALICE}"`)
    expect(line).toContain(`href="/account/${BOB}"`)
    expect(line).toContain('break-words')
    expect(line).not.toContain('truncate')
  })
})
