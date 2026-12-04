import { JBCoreContracts, jb721TiersHookAbi, jbMultiTerminalAbi, jbTokensAbi, jbV6ContractAddress } from '@bananapus/nana-sdk-core'
import { encodeAbiParameters, encodeEventTopics, erc20Abi, zeroAddress, type Abi, type Address, type TransactionReceipt } from 'viem'
import { describe, expect, it } from 'vitest'
import { confirmedProjectPayment, type ProjectPaymentEvidenceIntent } from '@/lib/project-payment-receipt'
import { knownPaymentRouterEntries } from '@/lib/rollout-addresses'

type Log = TransactionReceipt['logs'][number]
const chainId = 8453
const terminal = jbV6ContractAddress[JBCoreContracts.JBMultiTerminal][chainId]
const tokens = jbV6ContractAddress[JBCoreContracts.JBTokens][chainId]
const payer = '0x1111111111111111111111111111111111111111'
const beneficiary = '0x2222222222222222222222222222222222222222'
const hook = '0x3333333333333333333333333333333333333333'
const token = '0x4444444444444444444444444444444444444444'
const buyback = '0x5555555555555555555555555555555555555555'
const intent: ProjectPaymentEvidenceIntent = { chainId, projectId: 3, payer, beneficiary, terminal, viaRouter: false, projectToken: token, hook, memo: 'order' }

function log(abi: Abi, name: string, address: Address, args: Record<string, unknown>): Log {
  const event = abi.find(item => item.type === 'event' && item.name === name)
  if (!event || event.type !== 'event') throw new Error(name)
  const inputs = event.inputs.filter(input => !input.indexed)
  return { address, topics: encodeEventTopics({ abi: [event], eventName: name, args }), data: encodeAbiParameters(inputs, inputs.map(input => args[input.name!])) } as Log
}
const payment = (sender: Address = payer) => log(jbMultiTerminalAbi, 'Pay', terminal, {
  rulesetId: 2n, rulesetCycleNumber: 1n, projectId: 3n, payer: sender, beneficiary, amount: 1000n,
  newlyIssuedTokenCount: 12n, memo: 'order', metadata: '0x', caller: sender,
})
const amount = { token, value: 1000n, decimals: 18, currency: 1 }
const completed = (address: Address, sender: Address = payer) => log(jbMultiTerminalAbi, 'HookAfterRecordPay', terminal, {
  hook: address, context: { payer: sender, projectId: 3n, rulesetId: 2n, amount, forwardedAmount: amount, weight: 1n,
    newlyIssuedTokenCount: 12n, beneficiary, hookMetadata: '0x', payerMetadata: '0x' }, specificationAmount: 0n, caller: sender,
})
const nft = (id: bigint, owner: Address = beneficiary, collection: Address = hook) =>
  log(jb721TiersHookAbi, 'Mint', collection, { tokenId: id, tierId: 4n, beneficiary: owner, totalAmountPaid: 1000n, caller: terminal })
const ownership = (tokenId: bigint, from: Address, to: Address, collection: Address = hook) =>
  log(jb721TiersHookAbi, 'Transfer', collection, { tokenId, from, to })
const credit = (name: 'AddPayCredits' | 'UsePayCredits', delta: bigint) => log(jb721TiersHookAbi, name, hook,
  { amount: delta, newTotalCredits: 2300n, account: beneficiary, caller: terminal })
const transfer = (from: Address, to: Address, value: bigint) => log(erc20Abi, 'Transfer', token, { from, to, value })
const receipt = (...logs: Log[]) => ({ status: 'success', logs }) as const

describe('confirmed project payment evidence', () => {
  it('counts beneficiary mints, market delivery and earned credit in their completed hook calls', () => {
    const minted = log(jbTokensAbi, 'Mint', tokens, { holder: beneficiary, projectId: 3n, count: 20n, tokensWereClaimed: true, caller: buyback })
    const result = confirmedProjectPayment(receipt(
      transfer(zeroAddress, beneficiary, 12n), payment(),
      nft(1n), ownership(1n, zeroAddress, beneficiary), ownership(2n, zeroAddress, beneficiary), nft(2n),
      nft(3n, payer), nft(4n, beneficiary, buyback),
      credit('AddPayCredits', 16n), credit('UsePayCredits', 3n), completed(hook),
      transfer(zeroAddress, beneficiary, 20n), minted, transfer(buyback, beneficiary, 5n), completed(buyback),
      transfer(payer, beneficiary, 900n), nft(6n), credit('AddPayCredits', 90n),
    ), intent)
    expect(result).toEqual({ paidAmount: 1000n, beneficiaryTokenCount: 37n, addedShopCredit: 13n, tiers: [{ tierId: 4, quantity: 2 }] })
  })

  it('accepts a routed destination payment without labeling its converted amount as the original tender', () => {
    const [entry, router] = knownPaymentRouterEntries(chainId)
    const routed = { ...intent, terminal: entry, viaRouter: true }
    expect(confirmedProjectPayment(receipt(payment(router), nft(2n), ownership(2n, zeroAddress, beneficiary), completed(hook, router)), routed))
      .toEqual({ destinationPayment: { amount: 1000n, token, decimals: 18 }, beneficiaryTokenCount: 12n, addedShopCredit: 0n, tiers: [{ tierId: 4, quantity: 1 }] })
    expect(confirmedProjectPayment(receipt(payment(router)), routed).destinationPayment).toBeUndefined()
    expect(confirmedProjectPayment(receipt(payment(buyback)), routed).beneficiaryTokenCount).toBeUndefined()
  })

  it('only shows NFTs minted by the reviewed collection and held by the beneficiary when the transaction finishes', () => {
    expect(confirmedProjectPayment(receipt(
      payment(), nft(1n), ownership(1n, zeroAddress, beneficiary),
      nft(2n), ownership(2n, zeroAddress, beneficiary), nft(3n), ownership(3n, zeroAddress, beneficiary, buyback),
      nft(4n), completed(hook), ownership(4n, zeroAddress, beneficiary),
      ownership(1n, beneficiary, payer), ownership(2n, beneficiary, zeroAddress),
    ), intent).tiers).toEqual([])
  })

  it('omits unrelated recipients, untrusted emitters, unmatched closes, and ambiguous Safe batches', () => {
    const empty = { addedShopCredit: 0n, tiers: [] }
    for (const actual of [receipt(payment(), payment()), receipt({ ...payment(), address: hook }), receipt(payment(hook)), { status: 'reverted' as const, logs: [payment()] }]) {
      expect(confirmedProjectPayment(actual, intent)).toEqual(empty)
    }
    expect(confirmedProjectPayment(receipt(payment()), { ...intent, beneficiary: payer })).toEqual(empty)
    expect(confirmedProjectPayment(receipt(payment()), { ...intent, memo: 'other' })).toEqual(empty)
    expect(confirmedProjectPayment(receipt(payment(), nft(1n), credit('AddPayCredits', 40n), completed(hook, buyback), completed(hook)), intent))
      .toEqual({ paidAmount: 1000n, beneficiaryTokenCount: 12n, addedShopCredit: 0n, tiers: [] })
  })

  it('keeps plain issuance and positive empty-cart credit, and omits unproven token delivery', () => {
    expect(confirmedProjectPayment(receipt(payment(), credit('AddPayCredits', 10n), completed(hook)), intent))
      .toEqual({ paidAmount: 1000n, beneficiaryTokenCount: 12n, addedShopCredit: 10n, tiers: [] })
    expect(confirmedProjectPayment(receipt(payment(), transfer(buyback, beneficiary, 10n), completed(buyback)), { ...intent, projectToken: undefined }).beneficiaryTokenCount).toBeUndefined()
    expect(confirmedProjectPayment(receipt(payment(), credit('UsePayCredits', 12n), completed(hook)), intent).addedShopCredit).toBe(0n)
  })
})
