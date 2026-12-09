import { describe, expect, it } from 'vitest'
import { parseUnits, zeroAddress } from 'viem'
import { newDraftSplit, splitOk } from '@/components/create/SplitsEditor'
import { newDraftStage, stageIssuanceOk, stageOk } from '@/components/create/stage-draft'
import { itemOk, newDraftItem } from '@/components/create/store-draft'
import { draftSplitRecipient } from '@/lib/split-recipient'

const address = '0x1111111111111111111111111111111111111111'
const invalid = 'unfinished.eth.invalid'

describe('effective draft validation', () => {
  it('retains an inactive invalid recipient without blocking or dropping the selected split', () => {
    const split = { ...newDraftSplit(), value: '100', recipient: address, perChain: { 10: invalid } }
    expect(splitOk(split, 'percent', [1])).toBe(true)
    expect(draftSplitRecipient(split, 1).beneficiary).toBe(address)
    expect(splitOk(split, 'percent', [1, 10])).toBe(false)
    expect(split.perChain[10]).toBe(invalid)
    const stage = { ...newDraftStage(true), reservedSplits: [split] }
    expect(stageOk(stage, true, 'project', false, [1])).toBe(true)
    expect(stageOk(stage, true, 'project', false, [1, 10])).toBe(false)
    const item = { ...newDraftItem(), name: 'Item', price: '1', splits: [split] }
    expect(itemOk(item, [1])).toBe(true)
    expect(itemOk(item, [1, 10])).toBe(false)
  })

  it('never encodes an all-zero caller tuple for an invalid wallet, hook or project', () => {
    const base = { ...newDraftSplit(), value: '100' }
    const rows = [
      { ...base, recipient: zeroAddress },
      { ...base, kind: 'hook' as const, hookKind: 'custom' as const, hookAddress: zeroAddress },
      { ...base, kind: 'hook' as const, hookKind: 'fundmarket-legacy' as const, hookAddress: zeroAddress },
      { ...base, kind: 'project' as const, preferAddToBalance: true },
      { ...base, kind: 'project' as const, projectId: '0', preferAddToBalance: true },
    ]
    for (const row of rows) {
      expect(splitOk(row, 'percent', [1])).toBe(false)
      expect(() => draftSplitRecipient(row, 1)).toThrow()
    }
    expect(draftSplitRecipient({ ...base, kind: 'caller' }, 1)).toMatchObject({
      projectId: 0n, beneficiary: zeroAddress, hook: zeroAddress,
    })
  })

  it('validates effective project and beneficiary overrides, including add-to-balance', () => {
    const split = { ...newDraftSplit(), kind: 'project' as const, value: '100', projectId: '', beneficiary: '',
      perChain: { 1: '2', 10: 'unfinished' }, perChainBeneficiary: { 1: address, 10: invalid } }
    expect(splitOk(split, 'percent', [1])).toBe(true)
    expect(draftSplitRecipient(split, 1)).toMatchObject({ projectId: 2n, beneficiary: address })
    expect(splitOk(split, 'percent', [1, 10])).toBe(false)
    expect(splitOk({ ...split, perChainBeneficiary: {}, preferAddToBalance: true }, 'percent', [1])).toBe(true)
    expect(splitOk({ ...split, perChainBeneficiary: {} }, 'percent', [1])).toBe(false)
  })

  it('validates the auto-issuance beneficiary the mint chain encodes', () => {
    const row = { id: 'a', count: '100', address: '', chainId: 10, perChain: { 10: address } }
    const stage = { ...newDraftStage(true, 'revnet'), autoIssuances: [row] }
    expect(stageOk(stage, true, 'revnet', false, [1, 10])).toBe(true)
    expect(stageOk({ ...stage, autoIssuances: [{ ...row, perChain: { 10: invalid } }] }, true, 'revnet', false, [1, 10])).toBe(false)
  })

  it('ignores a tax and an allowance cap the launch does not encode', () => {
    const hidden = { ...newDraftStage(true), cashOuts: true, taxCustomOn: true, taxCustomPct: '',
      routedSurplusOn: true, surplusCapOn: true, surplusAmount: '' }
    expect(stageOk({ ...hidden, payouts: 'routed', routedMode: 'all' }, true)).toBe(true)
    expect(stageOk({ ...hidden, payouts: 'routed', routedMode: 'amounts' }, true)).toBe(false)
    expect(stageOk({ ...hidden, payouts: 'flexible', taxCustomOn: false }, true)).toBe(false)
  })

  it.each(['1e4', '0x10', '+1', ' 1 ', 'Infinity', 'NaN'])('rejects unsupported issuance syntax %s before encoding', issuanceRate => {
    const stage = { ...newDraftStage(true), issuanceRate }
    expect(stageIssuanceOk(stage, true)).toBe(false)
    expect(stageOk(stage, true)).toBe(false)
  })

  it.each(['0', '10000', '1.25', '.5', '1.', '0.000000000000000001'])('accepts encoder-compatible issuance %s', issuanceRate => {
    expect(stageIssuanceOk({ ...newDraftStage(true), issuanceRate }, true)).toBe(true)
    expect(() => parseUnits(issuanceRate, 18)).not.toThrow()
  })

  it('rejects unsupported numeric syntax in shop prices and effective payout amounts too', () => {
    expect(itemOk({ ...newDraftItem(), name: 'Item', price: '1e4' }, [1])).toBe(false)
    const split = { ...newDraftSplit(), recipient: address, value: '1', perChainAmount: { 10: '1e4' } }
    expect(splitOk(split, 'amount', [1])).toBe(true)
    expect(splitOk(split, 'amount', [1, 10])).toBe(false)
    expect(splitOk({ ...split, value: '1e4', perChainAmount: {} }, 'amount', [1])).toBe(false)
  })

  it('rejects reserved single supply on each effective selected chain', () => {
    const item = { ...newDraftItem(), name: 'Item', price: '1', supply: '1', reserveN: '2', reserveBeneficiary: address, perChainSupply: { 1: '2', 10: '1' } }
    expect(itemOk({ ...item, votingUnits: 'legacy custom value' }, [1])).toBe(true)
    expect(itemOk(item, [1])).toBe(true)
    expect(itemOk(item, [10])).toBe(false)
    expect(itemOk(item, [1, 10])).toBe(false)
    expect(itemOk({ ...item, perChainSupply: {} }, [1])).toBe(false)
    expect(itemOk({ ...item, perChainSupply: { 1: 'unlimited' } }, [1])).toBe(true)
    expect(itemOk({ ...item, reserveN: '' }, [10])).toBe(true)
  })

  it('preserves inherited later-stage issuance', () => {
    expect(stageIssuanceOk({ ...newDraftStage(false), issuanceRate: '' }, false)).toBe(true)
    expect(stageIssuanceOk({ ...newDraftStage(true), issuanceRate: '' }, true)).toBe(false)
  })
})
