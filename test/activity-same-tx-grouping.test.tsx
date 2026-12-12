import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  combinedActivityParts,
  groupSameTxEvents,
  projectFeedEvents,
} from '@/components/ActivityList'
import type { BsActivityEvent } from '@/lib/bendystraw'

vi.mock('@/hooks/useEnsName', () => ({
  useEnsName: () => ({ data: null }),
}))

function event(overrides: Partial<BsActivityEvent>): BsActivityEvent {
  return {
    id: 'e',
    chainId: 8453,
    projectId: 6,
    timestamp: 1,
    from: '0xfrom',
    txHash: '0xtx',
    payEvent: null,
    cashOutTokensEvent: null,
    ...overrides,
  } as BsActivityEvent
}

// The buyback shape: one tx carrying a pay (no issuance), the pool swap, and
// the reserved-rate remint. It must render as ONE line item attributed to the
// payer, not three rows with the swap pinned on the bundler EOA.
const pay = event({
  id: 'a',
  payEvent: {
    amount: '20000000',
    amountUsd: '19999360000000000000',
    beneficiary: '0xpayer',
    memo: 'Funding Human Creativity',
    newlyIssuedTokenCount: '0',
  },
})
const swap = event({
  id: 'b',
  from: '0xbundler',
  swapEvent: {
    direction: 'buy',
    from: '0xbundler',
    caller: '0xpool',
    projectTokenAmount: '28406000000000000000000',
    terminalTokenAmount: '20000000',
  },
} as Partial<BsActivityEvent>)
const mint = event({
  id: 'c',
  mintTokensEvent: {
    beneficiary: '0xpayer',
    beneficiaryTokenCount: '17043000000000000000000',
  },
} as Partial<BsActivityEvent>)

describe('buyback direction across the project, home, and account feeds', () => {
  const plainAction = (parts: ReturnType<typeof combinedActivityParts>) =>
    renderToStaticMarkup(<>{parts.action}</>).replace(/<[^>]*>/g, '')
  const swapOf = (direction: string, overrides: Partial<BsActivityEvent> = {}) =>
    event({
      ...swap,
      swapEvent: {
        ...swap.swapEvent!,
        direction,
        projectTokenAmount: '2340000000000000000',
        terminalTokenAmount: '23000000000000',
      },
      ...overrides,
    })
  const cashOut = event({
    id: 'cash-out',
    cashOutTokensEvent: {
      beneficiary: '0xseller',
      cashOutCount: '2390000000000000000',
      reclaimAmount: '23000000000000',
      reclaimAmountUsd: null,
    },
  })

  it.each(['sell', 'SELL'])('describes a %s swap as a sale and outward flow', direction => {
    const parts = combinedActivityParts([swapOf(direction)], 'SBB')
    expect(plainAction(parts)).toBe('sold 2.34 SBB via the buyback pool')
    expect(parts.direction).toBe('out')
    expect(parts.actor).toBe('0xbundler')
    expect(parts.amountRaw).toBe('23000000000000')
  })

  it('keeps both cash out and pool-sale amounts without describing a purchase', () => {
    const parts = combinedActivityParts([swapOf('sell'), cashOut], 'SBB')
    expect(plainAction(parts)).toBe(
      'cashed out 2.39 SBB and sold 2.34 SBB via the buyback pool',
    )
    expect(parts.actions).toHaveLength(2)
    expect(parts.direction).toBe('out')
    expect(parts.actor).toBe('0xseller')
  })

  it('keeps a fee project purchase separate from the sale in the same transaction', () => {
    const groups = groupSameTxEvents([
      cashOut,
      swapOf('sell'),
      swapOf('buy', { id: 'fee-buy', projectId: 1 }),
    ])
    expect(groups).toHaveLength(2)
    const sale = combinedActivityParts(groups[0], 'SBB')
    const purchase = combinedActivityParts(groups[1], 'JBX')
    expect(sale.direction).toBe('out')
    expect(plainAction(sale)).not.toContain('bought')
    expect(purchase.direction).toBe('in')
    expect(plainAction(purchase)).toBe('bought 2.34 JBX via the buyback pool')
  })

  it.each(['mint', 'MINT'])('describes a %s fallback as issuance', direction => {
    const parts = combinedActivityParts([swapOf(direction)], 'SBB')
    expect(plainAction(parts)).toBe('bought 2.34 SBB from issuance')
    expect(parts.direction).toBe('in')
    expect(parts.kind).toBe('Issuance')
  })

  it('does not invent a purchase or a reserve percentage for an unknown direction', () => {
    const unknown = swapOf('unknown')
    const parts = combinedActivityParts([unknown], 'SBB')
    expect(plainAction(parts)).toBe('swapped 2.34 SBB via the buyback pool')
    expect(parts.direction).toBeNull()
    const withMint = combinedActivityParts([
      unknown,
      event({
        ...mint,
        mintTokensEvent: { ...mint.mintTokensEvent!, beneficiaryTokenCount: '1000000000000000000' },
      }),
    ], 'SBB')
    expect(plainAction(withMint)).not.toContain('reserve')
  })

  it('does not infer a reserve from the combined receipt of a pool buy and leftover issuance', () => {
    const parts = combinedActivityParts([
      pay,
      event({ ...swap, swapEvent: { ...swap.swapEvent!, projectTokenAmount: '80000000000000000000' } }),
      event({
        ...swap,
        id: 'leftover',
        swapEvent: { ...swap.swapEvent!, direction: 'mint', projectTokenAmount: '20000000000000000000' },
      }),
      event({
        ...mint,
        mintTokensEvent: { ...mint.mintTokensEvent!, beneficiaryTokenCount: '70000000000000000000' },
      }),
    ], 'SBB')
    expect(plainAction(parts)).toContain('bought 80 SBB via the buyback pool')
    expect(plainAction(parts)).toContain('bought 20 SBB from issuance')
    expect(plainAction(parts)).toContain('minted 70 SBB')
    expect(plainAction(parts)).not.toContain('reserve')
  })

  it('names a pool buy once when the project reserves none of it', () => {
    // Base tx 0x8dfa28a2…: the hook burned its 3.32 SBB pool output and
    // reminted all of it to the payer.
    const count = '3323155319487796108'
    const parts = combinedActivityParts([
      pay,
      event({ ...swap, swapEvent: { ...swap.swapEvent!, projectTokenAmount: count } }),
      event({ ...mint, mintTokensEvent: { ...mint.mintTokensEvent!, beneficiaryTokenCount: count } }),
    ], 'SBB')
    expect(plainAction(parts)).toBe('bought 3.32 SBB via the buyback pool')
  })

  it("hides the hook's own remint when a cash out sells through the pool", () => {
    // The terminal burns the holder's tokens, then the hook remints the same
    // count to itself and sells it. That mint is plumbing, not a receipt.
    const hookRemint = event({
      ...mint,
      mintTokensEvent: {
        ...mint.mintTokensEvent!,
        beneficiary: '0xhook',
        beneficiaryTokenCount: '2340000000000000000',
      },
    })
    const parts = combinedActivityParts([cashOut, swapOf('sell'), hookRemint], 'SBB')
    expect(plainAction(parts)).toBe(
      'cashed out 2.39 SBB and sold 2.34 SBB via the buyback pool',
    )
    expect(parts.actions).toHaveLength(2)

    // The terminal reclaimed nothing: the row's amount is what the sale paid.
    const poolCashOut = event({
      ...cashOut,
      cashOutTokensEvent: { ...cashOut.cashOutTokensEvent!, reclaimAmount: '0', reclaimAmountUsd: '0' },
    })
    expect(combinedActivityParts([poolCashOut, swapOf('sell'), hookRemint], 'SBB').amountRaw).toBe(
      '23000000000000',
    )
  })

  it('does not pair a sale\'s internal mint with a pool purchase', () => {
    const parts = combinedActivityParts([swap, swapOf('sell', { id: 'sell' }), mint], 'SBB')
    expect(plainAction(parts)).toContain('sold 2.34 SBB via the buyback pool')
    expect(plainAction(parts)).toContain('minted')
    expect(plainAction(parts)).not.toContain('reserve')
  })
})

describe('groupSameTxEvents', () => {
  it('folds events sharing one tx and keeps other txs separate', () => {
    const other = event({ id: 'd', txHash: '0xother', payEvent: pay.payEvent })
    const groups = groupSameTxEvents([pay, swap, mint, other])
    expect(groups.map(group => group.length)).toEqual([3, 1])
  })

  it('keeps same-tx events apart across projects and chains', () => {
    const otherProject = event({ id: 'd', projectId: 1, payEvent: pay.payEvent })
    const otherChain = event({ id: 'e', chainId: 1, payEvent: pay.payEvent })
    expect(groupSameTxEvents([pay, otherProject, otherChain])).toHaveLength(3)
  })
})

describe('combinedActivityParts', () => {
  it('preserves every action without attributing a payment with no indexed caller to its beneficiary', () => {
    const parts = combinedActivityParts([swap, mint, pay], 'ART')
    expect(parts.actor).toBe('')
    expect(parts.direction).toBe('in')
    expect(parts.memo).toBe('Funding Human Creativity')
    expect(parts.amountRaw).toBe('20000000')
    // One fragment per event in reading order, minus the zero-issuance pay's
    // "paid into the project" — the amount + "in" tag already say that.
    expect(parts.actions).toHaveLength(2)
    const sentence = renderToStaticMarkup(<>{parts.action}</>)
    expect(sentence).not.toContain('paid into the project')
    expect(sentence).toContain('via the buyback pool')
    // The remint is explained, not shown as a bare mint: 17,043/28,406 ≈ 60%
    // of the swap output kept, so the line names the 40% reserve.
    expect(sentence).toContain('received')
    expect(sentence).toContain('after the 40% reserve')
    expect(sentence).not.toContain('minted')
    expect(sentence.indexOf('via the buyback pool')).toBeLessThan(
      sentence.indexOf('after the 40% reserve'),
    )
  })

  it('pairs each remint with its own swap when one tx holds two buyback pays', () => {
    const swapOf = (id: string, projectTokenAmount: string) =>
      event({
        id,
        from: '0xbundler',
        swapEvent: { ...swap.swapEvent!, projectTokenAmount },
      } as Partial<BsActivityEvent>)
    const mintOf = (id: string, beneficiaryTokenCount: string) =>
      event({
        id,
        mintTokensEvent: { beneficiary: '0xpayer', beneficiaryTokenCount },
      } as Partial<BsActivityEvent>)
    // 100 → 62 and 200 → 124 are both a 38% reserve.
    const parts = combinedActivityParts(
      [
        swapOf('s1', '100000000000000000000'),
        mintOf('m1', '62000000000000000000'),
        swapOf('s2', '200000000000000000000'),
        mintOf('m2', '124000000000000000000'),
      ],
      'ART',
    )
    const sentence = renderToStaticMarkup(<>{parts.action}</>)
    expect(sentence.match(/after the 38% reserve/g)).toHaveLength(2)
    expect(sentence).not.toContain('minted')

    // The indexer returns a tx's events in no particular order: pairing goes
    // by amount rank, so a shuffled tx labels every remint the same way.
    const shuffled = combinedActivityParts(
      [
        mintOf('m1', '62000000000000000000'),
        swapOf('s2', '200000000000000000000'),
        mintOf('m2', '124000000000000000000'),
        swapOf('s1', '100000000000000000000'),
      ],
      'ART',
    )
    const shuffledSentence = renderToStaticMarkup(<>{shuffled.action}</>)
    expect(shuffledSentence.match(/after the 38% reserve/g)).toHaveLength(2)
    expect(shuffledSentence).not.toContain('minted')
  })

  it("reads a fan-out (two pays in one tx) as the payer's total and who got what", () => {
    const payOf = (id: string, beneficiary: string, amount: string) =>
      event({
        id,
        from: '0xpayer',
        payEvent: { ...pay.payEvent!, beneficiary, amount, amountUsd: null, newlyIssuedTokenCount: '0' },
      })
    const swapOf = (id: string, projectTokenAmount: string) =>
      event({
        id,
        from: '0xpayer',
        swapEvent: { ...swap.swapEvent!, from: '0xpayer', projectTokenAmount },
      } as Partial<BsActivityEvent>)
    const mintOf = (id: string, beneficiary: string, beneficiaryTokenCount: string) =>
      event({
        id,
        mintTokensEvent: { beneficiary, beneficiaryTokenCount },
      } as Partial<BsActivityEvent>)
    const parts = combinedActivityParts(
      [
        payOf('p1', '0xalice', '4000000000000000'),
        swapOf('s1', '100000000000000000000'),
        mintOf('m1', '0xalice', '62000000000000000000'),
        payOf('p2', '0xbob', '6000000000000000'),
        swapOf('s2', '200000000000000000000'),
        mintOf('m2', '0xbob', '124000000000000000000'),
      ],
      'ART',
    )
    // The row is the payment: the payer and the total, not the first payee and its share.
    expect(parts.actor).toBe('')
    expect(parts.amountRaw).toBe('10000000000000000')
    const sentence = renderToStaticMarkup(<>{parts.action}</>)
    expect(sentence).toContain('0xalice')
    expect(sentence).toContain('0xbob')
    expect(sentence.match(/ got /g)).toHaveLength(2)
    expect(sentence.match(/after the 38% reserve/g)).toHaveLength(2)
    expect(sentence).not.toContain('bought')

    // With no reserve the remints still name who got what: a fan-out hides its swaps.
    const unreserved = combinedActivityParts(
      [
        payOf('p1', '0xalice', '4000000000000000'),
        swapOf('s1', '100000000000000000000'),
        mintOf('m1', '0xalice', '100000000000000000000'),
        payOf('p2', '0xbob', '6000000000000000'),
        swapOf('s2', '200000000000000000000'),
        mintOf('m2', '0xbob', '200000000000000000000'),
      ],
      'ART',
    )
    const unreservedSentence = renderToStaticMarkup(<>{unreserved.action}</>)
    expect(unreservedSentence.match(/ got /g)).toHaveLength(2)
    expect(unreservedSentence).not.toContain('bought')
  })

  it('drops the mint record when the pay itself issued the tokens', () => {
    // An issuance-route pay: its mintTokensEvent is the same issuance
    // double-reported, so only the pay fragment renders — worded like the
    // buyback fragment: "bought <amount> <token> <source>".
    const issuancePay = event({
      id: 'a',
      payEvent: {
        ...pay.payEvent!,
        newlyIssuedTokenCount: '207700000000000000000000',
      },
    })
    const parts = combinedActivityParts([issuancePay, mint], 'ART')
    expect(parts.actions).toHaveLength(1)
    const sentence = renderToStaticMarkup(<>{parts.actions[0]}</>)
    expect(sentence).toContain('bought')
    expect(sentence).toContain('from issuance')
    expect(sentence).not.toContain('minted')
  })

  it('leaves a lone event untouched', () => {
    const parts = combinedActivityParts([pay], 'ART')
    expect(renderToStaticMarkup(<>{parts.action}</>)).toBe(
      'paid into the project',
    )
  })
})

// A reserved distribution: the total plus one receipt per split, all in one
// tx. The row leads with the total and lists the recipients, largest first.
describe('reserved distributions', () => {
  const distribution = event({
    id: 'r',
    txHash: '0xreserved',
    sendReservedTokensToSplitsEvent: {
      tokenCount: '3600000000000000000000000',
      from: '0xfrom',
    },
  })
  const toAddress = event({
    id: 's1',
    txHash: '0xreserved',
    sendReservedTokensToSplitEvent: {
      tokenCount: '600000000000000000000000',
      beneficiary: '0xsmall',
      splitProjectId: 0,
      from: '0xfrom',
    },
  })
  const toProject = event({
    id: 's2',
    txHash: '0xreserved',
    sendReservedTokensToSplitEvent: {
      tokenCount: '3000000000000000000000000',
      beneficiary: '0x0000000000000000000000000000000000000000',
      splitProjectId: 7,
      from: '0xfrom',
    },
  })

  it('renders one row: the total as headline, a bullet per recipient', () => {
    const groups = groupSameTxEvents([toAddress, distribution, toProject])
    expect(groups).toHaveLength(1)
    const parts = combinedActivityParts(groups[0], 'ART')
    expect(parts.headline).toEqual({ amount: '3.6m ART', tag: 'reserved distro' })
    expect(parts.actor).toBe('0xfrom')
    const bullets = parts.actions.map(action =>
      renderToStaticMarkup(<>{action}</>),
    )
    expect(bullets).toHaveLength(2)
    expect(bullets[0]).toContain('3m ART')
    expect(bullets[0]).toContain('to project #7')
    expect(bullets[1]).toContain('600k ART')
    expect(bullets[1]).toContain('title="0xsmall"')
    expect(bullets.join()).not.toContain('distributed reserved')
  })

  it.each([0, 4052])('labels custom reserved hooks before interpreting reward group %s as a project', splitProjectId => {
    const hook = '0x1111111111111111111111111111111111111111'
    const receipt = event({
      ...toAddress,
      sendReservedTokensToSplitEvent: {
        ...toAddress.sendReservedTokensToSplitEvent!,
        hook,
        splitProjectId,
      },
    })
    const parts = combinedActivityParts([distribution, receipt], 'ART')
    const markup = renderToStaticMarkup(<>{parts.actions}</>)
    expect(markup).toContain(`https://basescan.org/address/${hook}`)
    expect(markup).toContain('hook')
    expect(markup).not.toContain(`project #${splitProjectId}`)
    expect(markup).not.toContain('title="0xsmall"')
  })

  it('admits receipts to the project feed only alongside their distribution', () => {
    expect(projectFeedEvents([toAddress, toProject])).toEqual([])
    expect(projectFeedEvents([toAddress, distribution])).toHaveLength(2)
    const other = event({ ...toAddress, txHash: '0xother' })
    expect(projectFeedEvents([other, distribution])).toEqual([distribution])
  })

  it('keeps a receipt without its distribution as a "received" line', () => {
    const parts = combinedActivityParts([toAddress], 'ART')
    expect(parts.headline).toBeNull()
    expect(renderToStaticMarkup(<>{parts.action}</>)).toContain(
      'from a reserved split',
    )
  })
})

// A bridge send (`prepare`) cashes the sucker's tokens out inside the same transaction. The feed
// says where the tokens are going, once, and never "cashed out" by a contract.
describe('a bridge send and the cash out inside it', () => {
  const SUCKER = '0x66766F2D20a9f4e8a2c51478b1506c07184286b3'
  const send = event({
    id: 'send',
    bridgeToOutboxEvent: {
      peerChainId: 1,
      projectTokenCount: '100130000000000000000',
      sucker: SUCKER.toLowerCase(),
      caller: '0xsafe',
    },
  })
  const inner = event({
    id: 'inner',
    cashOutTokensEvent: {
      cashOutCount: '100130000000000000000',
      reclaimAmount: '2481435124398494',
      reclaimAmountUsd: null,
      beneficiary: SUCKER,
      holder: SUCKER,
    },
  } as Partial<BsActivityEvent>)

  it('keeps the send and drops the sucker cash out', () => {
    expect(projectFeedEvents([inner, send]).map(row => row.id)).toEqual(['send'])
  })

  it('keeps a holder cash out, in that transaction or another', () => {
    const own = event({
      id: 'own',
      cashOutTokensEvent: { ...inner.cashOutTokensEvent!, holder: '0xholder' },
    } as Partial<BsActivityEvent>)
    const elsewhere = event({ ...inner, id: 'elsewhere', txHash: '0xother' })
    expect(projectFeedEvents([own, elsewhere, send]).map(row => row.id)).toEqual([
      'own',
      'elsewhere',
      'send',
    ])
  })

  it('drops the sucker cash out in feeds that group without the project filter, as the account feed does', () => {
    expect(groupSameTxEvents([inner, send]).map(group => group.map(row => row.id))).toEqual([['send']])
  })

  it('reads as sending the tokens to the other chain, by whoever called the sucker', () => {
    const [group] = groupSameTxEvents(projectFeedEvents([inner, send]))
    const parts = combinedActivityParts(group, 'REV')
    // A Safe's send is the Safe's, not the signer's who executed it.
    expect(parts.actor).toBe('0xsafe')
    expect(renderToStaticMarkup(<>{parts.action}</>)).toMatch(/sending.*100\.13 REV.*to Ethereum/)
  })

  it('keeps a Safe’s repayment the row, by the Safe, when a deposit shares its transaction', () => {
    const deposit = event({
      id: 'deposit',
      addToBalanceEvent: { amount: '1', amountUsd: '0', memo: '', from: '0xexecutor', token: '0x0', decimals: 18, tokenSymbol: 'ETH' },
    } as Partial<BsActivityEvent>)
    const repay = event({
      id: 'repay',
      repayLoanEvent: { repayBorrowAmount: '1', collateralCountToReturn: '1', caller: '0xsafe', from: '0xexecutor' },
    } as Partial<BsActivityEvent>)
    const [group] = groupSameTxEvents([deposit, repay])
    expect(combinedActivityParts(group, 'REV').actor).toBe('0xsafe')
  })

  it('names the account inside a bridge claim’s 32-byte beneficiary', () => {
    const claim = event({
      id: 'claim',
      bridgeClaimEvent: {
        peerChainId: 1,
        token: '0x0',
        beneficiary: `0x${'0'.repeat(24)}${'ab'.repeat(20)}`,
        projectTokenCount: '1000000000000000000',
        terminalTokenAmount: '0',
        caller: '0xcaller',
        from: '0xcaller',
      },
    } as Partial<BsActivityEvent>)
    expect(combinedActivityParts([claim], 'REV').actor).toBe(`0x${'ab'.repeat(20)}`)
  })
})

describe('signals', () => {
  it('reads a payment of nothing as a signal with its note, never as 0 paid', () => {
    const signal = event({
      id: 's',
      txHash: '0xsignal',
      payEvent: {
        amount: '0',
        amountUsd: '0',
        beneficiary: '0x1111111111111111111111111111111111111111',
        caller: '0x1111111111111111111111111111111111111111',
        memo: 'I believe in uncensorable contracts',
        newlyIssuedTokenCount: '0',
      },
    } as Partial<BsActivityEvent>)
    const parts = combinedActivityParts([signal], 'SOS')
    expect(parts.kind).toBe('Signal')
    expect(parts.amountRaw ?? null).toBeNull()
    expect(parts.amountUsd ?? null).toBeNull()
    expect(parts.memo).toBe('I believe in uncensorable contracts')
    const markup = renderToStaticMarkup(<>{parts.actions}{parts.attribution}</>)
    expect(markup).not.toMatch(/\b0 (ETH|SOS)\b/)
    expect(renderToStaticMarkup(<>{parts.attribution}</>)).toContain('Support signaled by')
  })
})
