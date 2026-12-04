import {
  JBCoreContracts, jb721TiersHookAbi, jbMultiTerminalAbi, jbTokensAbi,
  jbV6ContractAddress, type JBChainId,
} from '@bananapus/nana-sdk-core'
import { erc20Abi, isAddressEqual, parseEventLogs, zeroAddress, type Address, type TransactionReceipt } from 'viem'
import { knownPaymentRouterEntries } from './rollout-addresses'

export type ProjectPaymentEvidenceIntent = {
  chainId: JBChainId
  projectId: number
  payer: Address
  beneficiary: Address
  terminal: Address
  viaRouter: boolean
  projectToken?: Address | null
  hook?: Address | null
  memo?: string
}

type Evidence = {
  paidAmount?: bigint
  destinationPayment?: { amount: bigint; token: Address; decimals: number }
  beneficiaryTokenCount?: bigint
  tiers: { tierId: number; quantity: number }[]
  addedShopCredit: bigint
}

const terminalEvents = jbMultiTerminalAbi.filter(item => item.type === 'event' && (item.name === 'Pay' || item.name === 'HookAfterRecordPay'))
const shopEvents = jb721TiersHookAbi.filter(item => item.type === 'event' && (item.name === 'Mint' || item.name === 'AddPayCredits' || item.name === 'UsePayCredits'))
const tokenEvents = jbTokensAbi.filter(item => item.type === 'event' && (item.name === 'Mint' || item.name === 'Burn' || item.name === 'ClaimTokens' || item.name === 'TransferCredits'))
const transfers = erc20Abi.filter(item => item.type === 'event' && item.name === 'Transfer')
const nftTransfers = jb721TiersHookAbi.filter(item => item.type === 'event' && item.name === 'Transfer')

/** A later Safe action can send or burn an NFT minted earlier in the same transaction. */
function receivedNfts(logs: TransactionReceipt['logs'], collection: Address | null | undefined, beneficiary: Address) {
  const received = new Map<bigint, { mintedAt: number; owner: Address }>()
  if (!collection) return received
  for (const { args, logIndex } of parseEventLogs({ abi: nftTransfers, logs: logs.filter(log => isAddressEqual(log.address, collection)) })) {
    if (isAddressEqual(args.from, zeroAddress) && isAddressEqual(args.to, beneficiary)) {
      received.set(args.tokenId, { mintedAt: logIndex, owner: beneficiary })
    } else {
      const nft = received.get(args.tokenId)
      if (nft) nft.owner = args.to
    }
  }
  return received
}

/** Read only settlement evidenced by one canonical payment. A Safe execution can contain other calls. */
export function confirmedProjectPayment(receipt: Pick<TransactionReceipt, 'status' | 'logs'>, intent: ProjectPaymentEvidenceIntent): Evidence {
  const result: Evidence = { tiers: [], addedShopCredit: 0n }
  if (receipt.status !== 'success') return result
  const terminal = jbV6ContractAddress[JBCoreContracts.JBMultiTerminal][intent.chainId]
  const tokens = jbV6ContractAddress[JBCoreContracts.JBTokens][intent.chainId]
  if (!terminal || !tokens) return result
  const routers = intent.viaRouter ? knownPaymentRouterEntries(intent.chainId) : []
  const knownRouter = (address: Address) => routers.some(router => isAddressEqual(router, address))
  if (intent.viaRouter ? !knownRouter(intent.terminal) : !isAddressEqual(intent.terminal, terminal)) return result

  // Index within this receipt so hook windows don't depend on block-global logIndex values.
  const logs = receipt.logs.map((log, logIndex) => ({ ...log, logIndex }))
  const events = parseEventLogs({ abi: terminalEvents, logs: logs.filter(log => isAddressEqual(log.address, terminal)) })
  const payments = events.filter(event => event.eventName === 'Pay')
  if (payments.length !== 1) return result
  const pay = payments[0]
  const { payer, beneficiary, projectId, rulesetId, amount, newlyIssuedTokenCount, metadata, memo, caller } = pay.args
  if (projectId !== BigInt(intent.projectId) || !isAddressEqual(beneficiary, intent.beneficiary)
    || !isAddressEqual(caller, payer) || (intent.viaRouter ? !knownRouter(payer) : !isAddressEqual(payer, intent.payer))
    || (intent.memo !== undefined && memo !== intent.memo)) return result

  if (!intent.viaRouter) result.paidAmount = amount
  let delivered: bigint | undefined = newlyIssuedTokenCount
  let credit = 0n
  const quantities = new Map<number, number>()
  const nfts = receivedNfts(logs, intent.hook, beneficiary)
  let start = pay.logIndex + 1
  for (const event of events) {
    if (event.eventName !== 'HookAfterRecordPay' || event.logIndex < start) continue
    const windowStart = start
    const window = logs.slice(windowStart, event.logIndex)
    start = event.logIndex + 1
    const { context, hook } = event.args
    if (context.projectId !== projectId || context.rulesetId !== rulesetId || context.amount.value !== amount
      || context.payerMetadata !== metadata || context.newlyIssuedTokenCount !== newlyIssuedTokenCount
      || !isAddressEqual(context.payer, payer) || !isAddressEqual(context.beneficiary, beneficiary)
      || !isAddressEqual(event.args.caller, caller)) continue
    if (intent.viaRouter) {
      result.destinationPayment = { amount, token: context.amount.token, decimals: context.amount.decimals }
    }

    // Pay records the direct mint before callbacks. Buybacks may also mint a beneficiary share,
    // or transfer existing project ERC-20s. Ignore zero-address Transfer legs already counted by JBTokens.
    for (const log of parseEventLogs({ abi: tokenEvents, logs: window.filter(log => isAddressEqual(log.address, tokens)) })) {
      if (log.args.projectId !== projectId || delivered === undefined) continue
      if (log.eventName === 'Mint') {
        if (isAddressEqual(log.args.holder, beneficiary)) delivered += log.args.count
      } else if (log.eventName === 'TransferCredits') {
        if (isAddressEqual(log.args.recipient, beneficiary)) delivered += log.args.count
        if (isAddressEqual(log.args.holder, beneficiary)) delivered -= log.args.count
      } else if (isAddressEqual(log.args.holder, beneficiary) || (log.eventName === 'ClaimTokens' && isAddressEqual(log.args.beneficiary, beneficiary))) {
        // Claims and mixed burns can change both internal credits and ERC-20 balances.
        delivered = undefined
      }
    }
    if (delivered !== undefined) {
      const projectToken = intent.projectToken
      const tokenLogs = projectToken ? window.filter(log => isAddressEqual(log.address, projectToken)) : window
      for (const { args } of parseEventLogs({ abi: transfers, logs: tokenLogs })) {
        if (isAddressEqual(args.from, zeroAddress) || isAddressEqual(args.to, zeroAddress)) continue
        const incoming = isAddressEqual(args.to, beneficiary)
        const outgoing = isAddressEqual(args.from, beneficiary)
        if (!incoming && !outgoing) continue
        if (!intent.projectToken) {
          delivered = undefined
          break
        }
        if (incoming) delivered += args.value
        if (outgoing) delivered -= args.value
      }
    }

    if (!intent.hook || !isAddressEqual(hook, intent.hook)) continue
    for (const log of parseEventLogs({ abi: shopEvents, logs: window.filter(log => isAddressEqual(log.address, hook)) })) {
      if (!isAddressEqual(log.args.caller, terminal)) continue
      if (log.eventName === 'Mint') {
        if (!isAddressEqual(log.args.beneficiary, beneficiary) || log.args.tierId > BigInt(Number.MAX_SAFE_INTEGER)) continue
        const nft = nfts.get(log.args.tokenId)
        if (!nft || nft.mintedAt < windowStart || nft.mintedAt >= event.logIndex || !isAddressEqual(nft.owner, beneficiary)) continue
        nfts.delete(log.args.tokenId)
        const tierId = Number(log.args.tierId)
        quantities.set(tierId, (quantities.get(tierId) ?? 0) + 1)
      } else if (isAddressEqual(log.args.account, beneficiary)) {
        credit += log.eventName === 'AddPayCredits' ? log.args.amount : -log.args.amount
      }
    }
  }
  result.beneficiaryTokenCount = delivered !== undefined && delivered >= 0n ? delivered : undefined
  result.addedShopCredit = credit > 0n ? credit : 0n
  result.tiers = Array.from(quantities, ([tierId, quantity]) => ({ tierId, quantity }))
  return result
}
