import { beforeEach, describe, expect, it, vi } from 'vitest'
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionData, keccak256, stringToHex, zeroAddress, type Address, type Hex } from 'viem'
import { JBCoreContracts, jbV6ContractAddress, type JBChainId } from '@bananapus/nana-sdk-core'
import { JB_PROJECT_PAYER_DEPLOYER, jbProjectPayerDeployerAbi } from '@bananapus/nana-sdk-core/v6'
import { RELAYR_NATIVE_TOKEN, RELAYR_PAYMENT_ADDRESS, RELAYR_PAYMENT_SELECTOR, RelayrPaymentRevertedError, relayrPaymentChains, relayrPaymentDetails, relayrSignedRequests, sentRelayrPayment, type RelayrEntry, type RelayrPaymentDetails, type RelayrQuote } from '@bananapus/nana-sdk-core/review/relayr'

const ALICE = '0x1111111111111111111111111111111111111111' as Address
const ADMIN = '0x2222222222222222222222222222222222222222' as Address
const BENEFICIARY = '0x3333333333333333333333333333333333333333' as Address
const PAYER = '0x4444444444444444444444444444444444444444' as Address
const IMPLEMENTATION = '0x5555555555555555555555555555555555555555' as Address
const EXECUTOR = '0x6666666666666666666666666666666666666666' as Address
const BLOCK = `0x${'ab'.repeat(32)}` as Hex
const PAYMENT_HASH = `0x${'cd'.repeat(32)}` as Hex
const SAFE_PROPOSAL = `0x${'ef'.repeat(32)}` as Hex
const BUNDLE = '12345678-1234-1234-1234-123456789abc'

const mocks = vi.hoisted(() => ({
  address: '' as Address,
  chainId: 1,
  connectorUid: 'wallet-a',
  safe: false,
  getTransaction: vi.fn(), getReceipt: vi.fn(), getBlock: vi.fn(), getCode: vi.fn(), readContract: vi.fn(),
  getBlockNumber: vi.fn(), getLogs: vi.fn(),
  waitReceipt: vi.fn(), waitSafe: vi.fn(), simulate: vi.fn(), send: vi.fn(), review: vi.fn(),
  post: vi.fn(), pay: vi.fn(), poll: vi.fn(), funding: vi.fn(), paymentSent: vi.fn(),
  /** The SDK's recovery outcome, when a test fixes it; the real recovery otherwise. */
  recovered: undefined as unknown,
}))

vi.mock('@wagmi/core', () => ({ getAccount: () => ({ address: mocks.address, chainId: mocks.chainId, connector: { uid: mocks.connectorUid } }) }))
vi.mock('@/providers/Providers', async () => {
  const chains = await import('viem/chains')
  return { wagmiConfig: {}, SUPPORTED_CHAINS: [chains.mainnet, chains.optimism, chains.base, chains.arbitrum,
    chains.sepolia, chains.optimismSepolia, chains.baseSepolia, chains.arbitrumSepolia] }
})
vi.mock('@/lib/wallet-core', () => ({
  publicClient: (chain: number) => ({
    readContract: (args: unknown) => mocks.readContract(chain, args),
    getTransaction: (args: unknown) => mocks.getTransaction(chain, args),
    getTransactionReceipt: (args: unknown) => mocks.getReceipt(chain, args),
    getBlock: (args: unknown) => mocks.getBlock(chain, args),
    getBlockNumber: () => mocks.getBlockNumber(chain),
    getLogs: (args: unknown) => mocks.getLogs(chain, args),
    getBytecode: (args: unknown) => mocks.getCode(chain, args),
    waitForTransactionReceipt: (args: unknown) => mocks.waitReceipt(chain, args),
    // The account reads the SDK's write hold takes before a direct send opens the wallet.
    getChainId: async () => chain,
    getTransactionCount: async () => 3,
  }),
  connectedWallet: async (chain: number) => {
    mocks.chainId = chain
    return { account: mocks.address, wallet: { chain: { id: chain }, sendTransaction: (request: unknown) => mocks.send(chain, request) } }
  },
}))
vi.mock('@/lib/safe-connector', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/safe-connector')>()),
  isSafeConnection: () => mocks.safe,
  waitForSafeExecutionHash: mocks.waitSafe,
}))
vi.mock('@bananapus/nana-sdk-core/review', async importOriginal => ({
  ...(await importOriginal<typeof import('@bananapus/nana-sdk-core/review')>()),
  simulateStateChangingTransaction: mocks.simulate,
}))
vi.mock('@/lib/transaction-review', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/transaction-review')>()),
  requireFundingChainSelection: mocks.funding,
}))
vi.mock('@/lib/reviewed-send', () => ({ reviewedSendDeps: {} }))
/** Core's review, plans and held sends over this test's wallet; each review goes to `review`. */
vi.mock('@/lib/preload-review', async () => {
  const { coreReviews, fakeEngine } = await import('../support/core-review')
  const { writeHolds } = await import('@/lib/write-holds')
  const { publicClient } = await import('@/lib/wallet-core')
  coreReviews.answer.mockImplementation(async model => { await mocks.review(model); return true })
  const engine = fakeEngine({
    safe: () => mocks.safe,
    switchChain: async chainId => { mocks.chainId = chainId },
    send: ({ chainId, to, data, value, gas }) => mocks.send(chainId, { chain: { id: chainId }, account: mocks.address, to, data, value, gas }),
    hold: { holds: writeHolds, client: chainId => publicClient(chainId as never) },
  })
  return { loadReviewEngine: () => engine, loadReviewedSendDeps: async () => ({}) }
})
vi.mock('@/lib/write-holds', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/write-holds')>()
  return { ...actual, recoverSaved: ((...args: Parameters<typeof actual.recoverSaved>) =>
    mocks.recovered ? Promise.resolve(mocks.recovered) : actual.recoverSaved(...args)) as typeof actual.recoverSaved }
})
vi.mock('@/lib/relayr', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/relayr')>()),
  relayrPostBundle: mocks.post, relayrPay: mocks.pay, relayrPoll: mocks.poll,
}))

import { buildPayerDeploymentReview, payerStartOver, startOverPayerDeployment, finishPayerDeployment, loadPayerDeployment, payerDeploymentRequest,
  payerAttemptOf, payerDeploymentScope, runPayerDeployments, SAFE_PAYER_PENDING, verifyPayerDeployment, type PayerDeploymentSession } from '@/lib/payer-relayr'
import { isExpiredUnfundedRawQuote } from '@/lib/raw-relayr-lifecycle'
import { RelayrPaymentSubmittedError, relayrPay, relayrPoll } from '@/lib/relayr'
import { SAFE_EXEC_ABI } from '@bananapus/nana-sdk-core/safe-service'
import { SAFE_NONCE_GUIDANCE } from '@/lib/safe-connector'
import { clearViewAs, setViewAs } from '@/lib/viewAs'
import { keepOutcome } from '@bananapus/nana-sdk-core/review/locks'
import { lapsingLocksForTests } from '@bananapus/nana-sdk-core/testing'

/** A flow that never ends, for runs whose signal is not under test. */
const flow = new AbortController().signal

let review: PayerDeploymentSession
let projectId = 100
let storage: { getItem: ReturnType<typeof vi.fn>; setItem: ReturnType<typeof vi.fn>; removeItem: ReturnType<typeof vi.fn> }
const hashFor = (chain: number) => `0x${chain.toString(16).padStart(64, '0')}` as Hex
const directoryFor = (chain: number) => jbV6ContractAddress[JBCoreContracts.JBDirectory][chain as JBChainId]

function makeReview(chains = [1, 10]) {
  return buildPayerDeploymentReview({
    projects: chains.map((chain, index) => [chain, projectId + index] as const), selectedChainIds: chains,
    account: ALICE, owner: ADMIN, beneficiary: BENEFICIARY, memo: 'Treasury support', addToBalance: false,
  })
}

function quoteFor(entries: RelayrEntry[]): RelayrQuote {
  const deadline = Math.floor(Date.now() / 1_000) + 3_600
  return { bundle_uuid: BUNDLE, payment_info: relayrPaymentChains(entries.map(entry => entry.chain)).map(chain => ({ chain, amount: '1000',
    target: RELAYR_PAYMENT_ADDRESS, token: RELAYR_NATIVE_TOKEN, payment_deadline: deadline,
    calldata: `${RELAYR_PAYMENT_SELECTOR}${BUNDLE.replaceAll('-', '')}${'0'.repeat(32)}${deadline.toString(16).padStart(64, '0')}` as Hex })),
    transactions: entries.map((entry, index) => ({ request: entry,
      tx_uuid: `00000000-0000-0000-0000-${String(index + 1).padStart(12, '0')}` })),
    expectedTransactions: entries.map((entry, index) => ({ chain: entry.chain, entry,
      txUuid: `00000000-0000-0000-0000-${String(index + 1).padStart(12, '0')}` })),
  }
}

function records() {
  return review.calls.map((call, index) => ({
    tx_uuid: `00000000-0000-0000-0000-${String(index + 1).padStart(12, '0')}`,
    request: { chain: call.chainId, target: JB_PROJECT_PAYER_DEPLOYER, data: call.data, value: '0', virtual_nonce: 0 },
    status: { state: 'success', data: { hash: hashFor(call.chainId) } },
  }))
}

/** Exact canonical funding evidence, alongside the existing destination fixtures. */
function confirmSavedFunding() {
  const transaction = mocks.getTransaction.getMockImplementation()!
  const receipt = mocks.getReceipt.getMockImplementation()!
  mocks.getTransaction.mockImplementation(async (chain: number, args: { hash: Hex }) => {
    const sent = loadPayerDeployment(review.scope)?.payments?.find(payment => payment.hash === args.hash)
    return sent ? { hash: sent.hash, chainId: sent.chainId, from: ALICE, to: sent.target,
      input: sent.calldata, value: BigInt(sent.amount), blockHash: BLOCK, blockNumber: 100n } : transaction(chain, args)
  })
  mocks.getReceipt.mockImplementation(async (chain: number, args: { hash: Hex }) => {
    const sent = loadPayerDeployment(review.scope)?.payments?.find(payment => payment.hash === args.hash)
    return sent ? { transactionHash: sent.hash, to: sent.target, blockHash: BLOCK, blockNumber: 100n,
      status: 'success' } : receipt(chain, args)
  })
}

function receipt(chain: number) {
  const call = review.calls.find(call => call.chainId === chain)!
  const event = jbProjectPayerDeployerAbi.find(item => item.type === 'event')!
  return { status: 'success', transactionHash: hashFor(chain), blockHash: BLOCK, blockNumber: 100n, transactionIndex: 0,
    from: review.transport === 'direct' ? ALICE : EXECUTOR, to: review.transport === 'safe' ? ALICE : JB_PROJECT_PAYER_DEPLOYER,
    logs: [{ address: JB_PROJECT_PAYER_DEPLOYER,
      topics: encodeEventTopics({ abi: jbProjectPayerDeployerAbi, eventName: 'DeployProjectPayer', args: { projectPayer: PAYER } }),
      data: encodeAbiParameters(event.inputs.filter(input => !input.indexed), [BigInt(call.projectId), call.beneficiary, call.memo,
        '0x', call.addToBalance, directoryFor(chain), call.owner, review.transport === 'relayr' ? EXECUTOR : ALICE]),
    }, ...(review.transport === 'safe' ? [{ address: ALICE,
      topics: [keccak256(stringToHex('ExecutionSuccess(bytes32,uint256)')), SAFE_PROPOSAL],
      data: `0x${'00'.repeat(32)}` as Hex,
    }] : [])],
  }
}

beforeEach(() => {
  projectId += 10
  clearViewAs()
  mocks.connectorUid = 'wallet-a'
  mocks.address = ALICE
  mocks.chainId = 1
  mocks.safe = false
  mocks.recovered = undefined
  const values = new Map<string, string>()
  storage = { getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => { values.set(key, value) }), removeItem: vi.fn((key: string) => { values.delete(key) }) }
  vi.stubGlobal('window', { localStorage: storage })
  vi.stubGlobal('navigator', { locks: { request: async (_name: string, _options: unknown, callback: (lock: object) => unknown) => callback({}) } })
  review = makeReview()
  mocks.readContract.mockReset().mockImplementation(async (chain: number, args: { functionName: string }) =>
    args.functionName === 'DIRECTORY' ? directoryFor(chain) : args.functionName === 'IMPLEMENTATION' ? IMPLEMENTATION : ALICE)
  mocks.getTransaction.mockReset().mockImplementation(async (chain: number) => {
    const call = review.calls.find(call => call.chainId === chain)!
    return { hash: hashFor(chain), chainId: chain, blockHash: BLOCK, blockNumber: 100n, value: 0n, nonce: 3, transactionIndex: 0,
      from: review.transport === 'direct' ? ALICE : EXECUTOR,
      to: review.transport === 'safe' ? ALICE : JB_PROJECT_PAYER_DEPLOYER,
      input: review.transport === 'safe' ? encodeFunctionData({ abi: SAFE_EXEC_ABI, functionName: 'execTransaction',
        args: [JB_PROJECT_PAYER_DEPLOYER, 0n, call.data, 0, 0n, 0n, 0n, zeroAddress, zeroAddress, '0x'] }) : call.data,
    }
  })
  mocks.getReceipt.mockReset().mockImplementation(async (chain: number) => receipt(chain))
  mocks.getBlock.mockReset().mockImplementation(async (_chain: number, args?: { blockTag?: string; blockNumber?: bigint }) => args?.blockTag === 'finalized'
    ? { number: 100n, hash: BLOCK, timestamp: BigInt(Math.floor(Date.now() / 1_000)) } : { hash: BLOCK, number: args?.blockNumber ?? 100n })
  mocks.getBlockNumber.mockReset().mockResolvedValue(100n)
  mocks.getLogs.mockReset().mockResolvedValue([])
  mocks.getCode.mockReset().mockResolvedValue(`0x363d3d373d3d3d363d73${IMPLEMENTATION.slice(2)}5af43d82803e903d91602b57fd5bf3`)
  mocks.waitReceipt.mockReset().mockImplementation(async (chain: number) => receipt(chain))
  mocks.waitSafe.mockReset().mockImplementation(async (chain: number) => hashFor(chain))
  mocks.simulate.mockReset().mockResolvedValue(encodeAbiParameters([{ type: 'address' }], [PAYER]))
  mocks.review.mockReset().mockResolvedValue(undefined)
  mocks.funding.mockReset().mockImplementation(async (offers: { chainId: number }[], preferred?: number) =>
    offers.find(offer => offer.chainId === preferred)?.chainId ?? offers[0].chainId)
  mocks.send.mockReset().mockImplementation(async (chain: number) => mocks.safe ? SAFE_PROPOSAL : hashFor(chain))
  mocks.post.mockReset().mockImplementation(async (entries: RelayrEntry[]) => quoteFor(entries))
  mocks.pay.mockReset().mockImplementation(async ({ payment, bundleUuid, reverify, onSending, onSent }: Parameters<typeof relayrPay>[0]) => {
    const details = relayrPaymentDetails(payment, { bundleUuid, destinationChainIds: review.calls.map(call => call.chainId) })
    await reverify?.()
    await onSending?.(details)
    mocks.paymentSent()
    const payments = [sentRelayrPayment(details, PAYMENT_HASH)]
    await onSent?.(payments)
    return { hash: PAYMENT_HASH, payments }
  })
  mocks.poll.mockReset().mockImplementation(async (...args: Parameters<typeof relayrPoll>) => {
    await args[2]?.(records())
    return records()
  })
})

describe('payer deployment review and raw Relayr execution', () => {
  it('deploys on all four testnets using one raw bundle and one explicitly chosen testnet payment', async () => {
    const testnets = [11155111, 11155420, 84532, 421614]
    review = makeReview(testnets)
    // The fee is paid where the review bounded it: the wallet's chain.
    mocks.chainId = 84532
    const result = await runPayerDeployments(review, vi.fn(), flow)
    expect(result.phase).toBe('complete')
    expect(mocks.post).toHaveBeenCalledTimes(1)
    expect(mocks.post.mock.calls[0][0].map((entry: RelayrEntry) => entry.chain)).toEqual(testnets)
    expect(mocks.funding).toHaveBeenCalledTimes(1)
    expect(mocks.pay.mock.calls[0][0].payment.chain).toBe(84532)
    expect(mocks.pay.mock.calls[0][0].planned).toMatchObject({ round: review.id })
    expect(mocks.pay.mock.calls[0][0].destinationChainIds).toEqual(testnets)
    expect(mocks.paymentSent).toHaveBeenCalledTimes(1)
    expect(mocks.send).not.toHaveBeenCalled()
  })

  it('pays on the wallet\'s funding chain within the review when it deploys on no chain there', async () => {
    review = makeReview([1, 10])
    mocks.chainId = 8453
    const result = await runPayerDeployments(review, vi.fn(), flow)
    expect(result.phase).toBe('complete')
    expect(mocks.funding).toHaveBeenCalledTimes(1)
    expect(mocks.pay.mock.calls[0][0]).toMatchObject({ payment: { chain: 8453 }, planned: { round: review.id } })
  })

  /** Relayr reports the bundle as `body` says, by default unpaid with every call pending. */
  function relayrReports(body: Record<string, unknown> = {}) {
    vi.mocked(fetch).mockImplementation(async () => new Response(JSON.stringify({ bundle_uuid: BUNDLE, payment_received: false,
      transactions: records().map(({ status: _, ...record }) => ({ ...record, status: { state: 'Pending' } })), ...body }), { status: 200 }))
  }

  it('keeps the raw bundle without opening funding when testnet quotes offer only mainnet payments', async () => {
    review = makeReview([11155111, 11155420])
    relayrReports()
    mocks.post.mockImplementation(async (entries: RelayrEntry[]) => ({ ...quoteFor(entries),
      payment_info: quoteFor([{ ...entries[0], chain: 1 }]).payment_info,
    }))
    await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toThrow(/network family/)
    expect(loadPayerDeployment(review.scope)?.phase).toBe('quoted')
    expect(mocks.post).toHaveBeenCalledTimes(1)
    expect(mocks.funding).not.toHaveBeenCalled()
    expect(mocks.pay).not.toHaveBeenCalled()
  })

  it('does not release an apparently expired quote while canonical finalized time can still fund it', async () => {
    mocks.pay.mockRejectedValueOnce(new Error('Payment review cancelled.'))
    await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toThrow(/cancelled/)
    const saved = loadPayerDeployment(review.scope)!
    const chainTime = Math.floor(Date.now() / 1_000)
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_601_000)
    mocks.getBlock.mockImplementation(async (_chain: number, args?: { blockTag?: string }) => args?.blockTag === 'finalized'
      ? { number: 100n, hash: BLOCK, timestamp: BigInt(chainTime) } : { hash: BLOCK })
    relayrReports()
    expect(await isExpiredUnfundedRawQuote(saved, [1, 10])).toBe(false)
    expect(mocks.post).toHaveBeenCalledTimes(1)
    expect(mocks.paymentSent).not.toHaveBeenCalled()
  })

  it('proves an expired unfunded quote releasable without publishing or paying again', async () => {
    mocks.pay.mockRejectedValueOnce(new Error('Payment review cancelled.'))
    await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toThrow(/cancelled/)
    const saved = loadPayerDeployment(review.scope)!
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_601_000)
    relayrReports()
    expect(await isExpiredUnfundedRawQuote(saved, [1, 10])).toBe(true)
    expect(mocks.post).toHaveBeenCalledTimes(1)
    expect(mocks.paymentSent).not.toHaveBeenCalled()
    expect(loadPayerDeployment(review.scope)?.phase).toBe('quoted')
  })

  it('quotes the same raw calls again once the saved unpaid quote can no longer be paid, after Relayr confirms none ran', async () => {
    mocks.pay.mockRejectedValueOnce(new Error('Payment review cancelled.'))
    await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toThrow(/cancelled/)
    expect(loadPayerDeployment(review.scope)?.phase).toBe('quoted')
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_601_000)
    relayrReports()
    const result = await runPayerDeployments(loadPayerDeployment(review.scope)!, vi.fn(), flow)
    expect(result.phase).toBe('complete')
    expect(mocks.post).toHaveBeenCalledTimes(2)
    expect(mocks.post.mock.calls[1][0]).toEqual(mocks.post.mock.calls[0][0])
    expect(mocks.paymentSent).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledWith(`https://api.relayr.ba5ed.com/v1/bundle/${BUNDLE}`, expect.objectContaining({ cache: 'no-store' }))
  })

  it.each<[string, Record<string, unknown>, string, string]>([
    ['reports a payment', { payment_received: true }, 'paid',
      'Relayr already reports a payment for this bundle. Do not pay again.'],
    ['does not say whether it was paid', { payment_received: null }, 'unknown',
      'Relayr has not said whether this bundle is paid. Do not pay again yet; check it later.'],
    ['reports a call running', { transactions: [{ tx_uuid: '00000000-0000-0000-0000-000000000001', status: { state: 'Included' } }] }, 'running',
      'Relayr reports a transaction of this bundle as running or run. Do not pay again.'],
    ['names another bundle', { bundle_uuid: '00000000-0000-0000-0000-000000000009' }, 'unknown',
      'Relayr has not said whether this bundle is paid. Do not pay again yet; check it later.'],
  ])('keeps an unpaid quote that can no longer be paid while Relayr %s, saying why', async (_, body, reason, message) => {
    mocks.pay.mockRejectedValueOnce(new Error('Payment review cancelled.'))
    await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toThrow(/cancelled/)
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_601_000)
    relayrReports(body)
    await expect(runPayerDeployments(loadPayerDeployment(review.scope)!, vi.fn(), flow)).rejects.toMatchObject({
      name: 'RelayrPaymentRetryError', reason, message })
    expect(loadPayerDeployment(review.scope)?.phase).toBe('quoted')
    expect(mocks.post).toHaveBeenCalledTimes(1)
    expect(mocks.paymentSent).not.toHaveBeenCalled()
  })

  it('uses each linked project ID and the explicit admin/beneficiary in raw factory calls with one chosen funding payment', async () => {
    const progress = vi.fn()
    const result = await runPayerDeployments(review, vi.fn(), flow, progress)
    expect(result.phase).toBe('complete')
    const events = progress.mock.calls.map(([event]) => event)
    expect(events.slice(0, 5).map(event => event.phase)).toEqual(['quoting', 'choosing', 'paying', 'payment-submitted', 'payment-confirmed'])
    expect(events.slice(5).every(event => event.phase === 'executing' && event.signedCount === 0)).toBe(true)
    expect(events.at(-1)).toMatchObject({ paymentHash: PAYMENT_HASH, paymentChainId: 1, receiptConfirmed: true })
    expect(result.feeReceipt).toEqual({ hash: PAYMENT_HASH, status: 'confirmed' })
    expect(result.outcomes.map(outcome => outcome.payer)).toEqual([PAYER, PAYER])
    const entries = mocks.post.mock.calls[0][0] as RelayrEntry[]
    expect(entries).toHaveLength(2)
    entries.forEach((entry, index) => {
      expect(entry.target).toBe(JB_PROJECT_PAYER_DEPLOYER)
      const decoded = decodeFunctionData({ abi: jbProjectPayerDeployerAbi, data: entry.data })
      expect(decoded.args).toEqual([BigInt(projectId + index), BENEFICIARY, 'Treasury support', '0x', false, ADMIN])
    })
    expect(mocks.funding).toHaveBeenCalledTimes(1)
    expect(mocks.pay.mock.calls[0][0].payment.chain).toBe(1)
    expect(mocks.paymentSent).toHaveBeenCalledTimes(1)
    expect(mocks.send).not.toHaveBeenCalled()
    expect(loadPayerDeployment(review.scope)?.phase).toBe('complete')
  })

  it('keeps the original unpaid quote and frozen settings when the payment review is canceled', async () => {
    mocks.pay.mockRejectedValueOnce(new Error('Payment review cancelled.'))
    await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toThrow(/cancelled/)
    const saved = loadPayerDeployment(review.scope)!
    expect(saved.phase).toBe('quoted')
    expect(mocks.paymentSent).not.toHaveBeenCalled()
    const edited = { ...review, calls: [{ ...review.calls[0], memo: 'changed' }, review.calls[1]] }
    await expect(runPayerDeployments(edited, vi.fn(), flow)).rejects.toThrow(/previous payer deployment/)
    await runPayerDeployments(saved, vi.fn(), flow)
    expect(mocks.post).toHaveBeenCalledTimes(1)
    expect(mocks.paymentSent).toHaveBeenCalledTimes(1)
  })

  it('never republishes a raw factory bundle when the original quote response was lost', async () => {
    mocks.post.mockRejectedValueOnce(new Error('Quote connection lost.'))
    await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toThrow(/connection lost/)
    const saved = loadPayerDeployment(review.scope)!
    expect(saved.phase).toBe('publishing')
    await expect(runPayerDeployments(saved, vi.fn(), flow)).rejects.toThrow(/duplicate addresses/)
    expect(mocks.post).toHaveBeenCalledTimes(1)
    expect(mocks.paymentSent).not.toHaveBeenCalled()
  })

  it('starts over at once when nothing was published', () => {
    expect(payerStartOver({ ...review, phase: 'reviewed' })).toBe('ready')
    expect(payerStartOver({ ...review, phase: 'reviewed', archived: true })).toBeNull()
  })

  it('starts over a declined payment only once its quote is past at a finalized block and unpaid', async () => {
    mocks.pay.mockRejectedValueOnce(new Error('Payment review cancelled.'))
    await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toThrow(/cancelled/)
    const saved = loadPayerDeployment(review.scope)!
    expect(payerStartOver(saved)).toEqual({ until: expect.any(Number) })
    await expect(startOverPayerDeployment(review.id)).rejects.toThrow('may still go through')
    const chainTime = Math.floor(Date.now() / 1_000)
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_601_000)
    expect(payerStartOver(saved)).toBe('ready')
    // The device clock is past the deadline, the chain is not.
    mocks.getBlock.mockImplementation(async (_chain: number, args?: { blockTag?: string }) => args?.blockTag === 'finalized'
      ? { number: 100n, hash: BLOCK, timestamp: BigInt(chainTime) } : { hash: BLOCK })
    relayrReports()
    await expect(startOverPayerDeployment(review.id)).rejects.toThrow('still expiring')
    expect(loadPayerDeployment(review.scope)?.id).toBe(review.id)
    mocks.getBlock.mockImplementation(async (_chain: number, args?: { blockTag?: string }) => args?.blockTag === 'finalized'
      ? { number: 100n, hash: BLOCK, timestamp: BigInt(Math.floor(Date.now() / 1_000)) } : { hash: BLOCK })
    await startOverPayerDeployment(review.id)
    expect(loadPayerDeployment(review.scope)).toBeNull()
    expect(mocks.paymentSent).not.toHaveBeenCalled()
  })

  it('never starts over a deployment whose quote response was lost, or whose payment or send may be out', async () => {
    mocks.post.mockRejectedValueOnce(new Error('Quote connection lost.'))
    await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toThrow(/connection lost/)
    expect(payerStartOver(loadPayerDeployment(review.scope)!)).toBeNull()
    await expect(startOverPayerDeployment(review.id)).rejects.toThrow('may still go through')
    review = { ...makeReview([11155111, 11155420]), transport: 'direct' }
    mocks.send.mockRejectedValueOnce(new Error('Wallet send response lost.'))
    await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toThrow(/response lost/)
    const saved = loadPayerDeployment(review.scope)!
    expect(payerStartOver(saved)).toBeNull()
    expect(payerStartOver({ ...saved, phase: 'payment-sending' })).toBeNull()
    await expect(startOverPayerDeployment(review.id)).rejects.toThrow('may still go through')
  })

  it('retains verified partial results and only checks the original paid bundle on recovery', async () => {
    mocks.poll.mockImplementationOnce(async (...args: Parameters<typeof relayrPoll>) => {
      const partial = records()
      partial[1].status = { state: 'failed', data: { hash: '' as Hex } }
      await args[2]?.(partial)
      throw new Error('One destination failed.')
    })
    await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toThrow(/destination failed/)
    const saved = loadPayerDeployment(review.scope)!
    expect(saved.outcomes.map(outcome => outcome.state)).toEqual(['verified', 'ready'])
    expect(saved.paymentHash).toBe(PAYMENT_HASH)
    confirmSavedFunding()
    await runPayerDeployments(saved, vi.fn(), flow)
    expect(mocks.post).toHaveBeenCalledTimes(1)
    expect(mocks.paymentSent).toHaveBeenCalledTimes(1)
    expect(loadPayerDeployment(review.scope)?.phase).toBe('complete')
  })

  it.each([true, false])('reconciles submitted funding without another payment (canonical funding available: %s)', async available => {
    const pay = mocks.pay.getMockImplementation()!
    mocks.pay.mockImplementationOnce(async args => {
      await pay(args)
      throw new RelayrPaymentSubmittedError(PAYMENT_HASH, args.payment.chain)
    })
    if (available) confirmSavedFunding()
    if (available) {
      await expect(runPayerDeployments(review, vi.fn(), flow)).resolves.toMatchObject({ phase: 'complete' })
      expect(mocks.poll).toHaveBeenCalledOnce()
    } else {
      await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toThrow(/cannot be confirmed yet/)
      expect(loadPayerDeployment(review.scope)).toMatchObject({ phase: 'executing', paymentHash: PAYMENT_HASH })
      expect(mocks.poll).not.toHaveBeenCalled()
      confirmSavedFunding()
      await expect(runPayerDeployments(loadPayerDeployment(review.scope)!, vi.fn(), flow)).resolves.toMatchObject({ phase: 'complete' })
    }
    expect(mocks.post).toHaveBeenCalledOnce()
    expect(mocks.pay).toHaveBeenCalledOnce()
    expect(mocks.paymentSent).toHaveBeenCalledOnce()
  })

  it.each(['hash', 'chain'] as const)('does not reconcile a submitted error for another funding %s', async changed => {
    const pay = mocks.pay.getMockImplementation()!
    mocks.pay.mockImplementationOnce(async args => {
      await pay(args)
      throw new RelayrPaymentSubmittedError(changed === 'hash' ? hashFor(99) : PAYMENT_HASH,
        changed === 'chain' ? 10 : args.payment.chain)
    })
    confirmSavedFunding()
    await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toMatchObject({ name: 'RelayrPaymentSubmittedError' })
    expect(mocks.poll).not.toHaveBeenCalled()
    expect(mocks.pay).toHaveBeenCalledOnce()
    expect(loadPayerDeployment(review.scope)).toMatchObject({ phase: 'executing', paymentHash: PAYMENT_HASH })
  })

  it('preserves destination proof after reconciling submitted funding', async () => {
    const pay = mocks.pay.getMockImplementation()!
    mocks.pay.mockImplementationOnce(async args => {
      await pay(args)
      throw new RelayrPaymentSubmittedError(PAYMENT_HASH, args.payment.chain)
    })
    confirmSavedFunding()
    const transaction = mocks.getTransaction.getMockImplementation()!
    mocks.getTransaction.mockImplementation(async (chain: number, args: { hash: Hex }) => {
      const result = await transaction(chain, args)
      return args.hash === PAYMENT_HASH ? result : { ...result, input: '0xdeadbeef' }
    })
    await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toThrow(/remain unresolved/)
    expect(loadPayerDeployment(review.scope)).toMatchObject({ phase: 'executing', paymentHash: PAYMENT_HASH })
    expect(mocks.pay).toHaveBeenCalledOnce()
  })

  it('persists the payment send window and never repays an ambiguous no-hash send', async () => {
    mocks.pay.mockImplementationOnce(async ({ payment, bundleUuid, onSending }: Parameters<typeof relayrPay>[0]) => {
      await onSending?.(relayrPaymentDetails(payment, { bundleUuid, destinationChainIds: review.calls.map(call => call.chainId) }))
      expect(loadPayerDeployment(review.scope)?.phase).toBe('payment-sending')
      throw new Error('Wallet disconnected after send.')
    })
    await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toThrow(/disconnected/)
    const shown = await runPayerDeployments(loadPayerDeployment(review.scope)!, vi.fn(), flow).catch(error => error)
    expect(shown).toMatchObject({ name: 'SavedAttemptShownError', message: expect.stringMatching(/wallet funding result is uncertain/) })
    expect(mocks.pay).toHaveBeenCalledTimes(1)
    // The SDK's one check, never a dead end: once the user checked it, the attempt is archived and a new review may start.
    const { savedAttempts } = await import('@/lib/write-holds')
    const outcome = await savedAttempts.recover(shown.attempt, { getChainId: async () => shown.attempt.chainId } as never)
    expect(outcome.status).toBe('check')
    if (outcome.status !== 'check') return
    await expect(savedAttempts.retire(shown.attempt, { by: 'check', outcome })).resolves.toMatchObject({ retired: true })
    await expect(runPayerDeployments(loadPayerDeployment(review.scope)!, vi.fn(), flow)).rejects.toThrow(/You checked this payment/)
    expect(loadPayerDeployment(review.scope)).toBeNull()
    expect(mocks.pay).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['the payment hash', true, { phase: 'executing', payments: [expect.objectContaining({ hash: PAYMENT_HASH })] }],
    ['a definite rejection', false, { phase: 'quoted' }],
  ] as const)('keeps %s the wallet returned after its lock lapsed, under a fresh lock', async (_name, paid, outcome) => {
    const leases = lapsingLocksForTests()
    vi.stubGlobal('navigator', { locks: leases.locks })
    // relayrPay's engine keeps each outcome its callback refused for a lost lock, as core does.
    mocks.pay.mockImplementationOnce(async ({ payment, bundleUuid, destinationChainIds, onSending, onSent, onUnsent, locks }: Parameters<typeof relayrPay>[0]) => {
      const details = relayrPaymentDetails(payment, { bundleUuid, destinationChainIds })
      await onSending?.(details)
      leases.lapse()
      if (!paid) {
        await keepOutcome(locks, () => onUnsent?.())
        throw Object.assign(new Error('Rejected'), { code: 4001 })
      }
      const payments = [sentRelayrPayment(details, PAYMENT_HASH)]
      await keepOutcome(locks, () => onSent?.(payments))
      return { hash: PAYMENT_HASH, payments }
    })
    await runPayerDeployments(review, vi.fn(), flow).catch(() => {})
    await vi.waitFor(() => expect(loadPayerDeployment(review.scope)).toMatchObject(outcome))
  })

  it('keeps a saved payment the chain shows to be another transaction pending, since raw calls carry no nonce or deadline to prove them dead', async () => {
    mocks.pay.mockImplementationOnce(async ({ payment, bundleUuid, destinationChainIds, onSending, onSent }: Parameters<typeof relayrPay>[0]) => {
      const details = relayrPaymentDetails(payment, { bundleUuid, destinationChainIds })
      await onSending?.(details)
      await onSent?.([sentRelayrPayment(details, PAYMENT_HASH)])
      throw new RelayrPaymentSubmittedError(PAYMENT_HASH, payment.chain)
    })
    await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toThrow(/cannot be confirmed yet/)
    const sent = loadPayerDeployment(review.scope)!.payments![0]
    // The SDK reads no signed request in them, so none can ever be dead.
    expect(relayrSignedRequests(loadPayerDeployment(review.scope)!.quote!.expectedTransactions!.map(binding => binding.entry))).toBeNull()
    // The funding chain holds a call to another contract under the saved hash.
    const transaction = mocks.getTransaction.getMockImplementation()!
    const receipt = mocks.getReceipt.getMockImplementation()!
    mocks.getTransaction.mockImplementation(async (chain: number, args: { hash: Hex }) => args.hash === PAYMENT_HASH
      ? { hash: PAYMENT_HASH, chainId: sent.chainId, from: ALICE, to: ADMIN, input: '0x', value: BigInt(sent.amount), blockHash: BLOCK, blockNumber: 100n }
      : transaction(chain, args))
    mocks.getReceipt.mockImplementation(async (chain: number, args: { hash: Hex }) => args.hash === PAYMENT_HASH
      ? { transactionHash: PAYMENT_HASH, to: ADMIN, blockHash: BLOCK, blockNumber: 100n, status: 'success' }
      : receipt(chain, args))
    // It can't be authenticated: the SDK's one check, never a dead end and never a second payment.
    let shown: unknown
    for (let resume = 0; resume < 2; resume += 1) {
      shown = await runPayerDeployments(loadPayerDeployment(review.scope)!, vi.fn(), flow).catch(error => error)
      expect(shown).toMatchObject({ name: 'SavedAttemptShownError' })
    }
    expect(loadPayerDeployment(review.scope)).toMatchObject({ phase: 'executing', payments: [expect.objectContaining({ hash: PAYMENT_HASH })] })
    expect(mocks.poll).not.toHaveBeenCalled()
    expect(mocks.post).toHaveBeenCalledTimes(1)
    expect(mocks.pay).toHaveBeenCalledTimes(1)
    // Only the user's check retires it: the attempt is archived unresolved, and a new review may deploy again.
    const { savedAttempts } = await import('@/lib/write-holds')
    const { publicClient } = await import('@/lib/wallet-core')
    const { attempt } = shown as { attempt: Parameters<typeof savedAttempts.recover>[0] }
    const outcome = await savedAttempts.recover(attempt, publicClient(attempt.chainId as JBChainId) as never)
    expect(outcome.status).toBe('check')
    if (outcome.status !== 'check') return
    await expect(savedAttempts.retire(attempt, { by: 'check', outcome })).resolves.toMatchObject({ retired: true })
    const id = loadPayerDeployment(review.scope)!.id
    await expect(runPayerDeployments(loadPayerDeployment(review.scope)!, vi.fn(), flow)).rejects.toThrow(/You checked this payment/)
    expect(loadPayerDeployment(review.scope)).toBeNull()
    expect(mocks.pay).toHaveBeenCalledTimes(1)
    expect(id).toBe(review.id)
  })

  it('stops before publication if browser storage cannot preserve the frozen review', async () => {
    storage.setItem.mockImplementation(() => { throw new Error('Storage blocked.') })
    await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toThrow(/browser storage/)
    expect(mocks.post).not.toHaveBeenCalled()
    expect(mocks.paymentSent).not.toHaveBeenCalled()
  })

  it('refuses a quote that substituted another factory target', async () => {
    mocks.post.mockImplementationOnce(async (entries: RelayrEntry[]) => {
      const quote = quoteFor(entries)
      quote.expectedTransactions![0].entry = { ...entries[0], target: ADMIN }
      return quote
    })
    await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toThrow(/changed a reviewed deployment/)
    expect(mocks.paymentSent).not.toHaveBeenCalled()
    expect(loadPayerDeployment(review.scope)?.phase).toBe('publishing')
  })

  it('keeps the returned payment hash in memory when its post-send storage write fails', async () => {
    const original = storage.setItem.getMockImplementation() as (key: string, value: string) => void
    storage.setItem.mockImplementation((key: string, value: string) => {
      if (key.includes('journal:') && JSON.parse(value).phase === 'executing') throw new Error('Storage filled up.')
      return original(key, value)
    })
    await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toThrow(/browser storage/)
    const saved = loadPayerDeployment(review.scope)!
    expect(saved).toMatchObject({ phase: 'executing', paymentHash: PAYMENT_HASH })
    storage.setItem.mockImplementation(original)
    confirmSavedFunding()
    await runPayerDeployments(saved, vi.fn(), flow)
    expect(mocks.paymentSent).toHaveBeenCalledTimes(1)
    expect(mocks.pay).toHaveBeenCalledTimes(1)
  })

  it('keeps a saved deployment whose payment record is malformed pending', async () => {
    mocks.pay.mockRejectedValueOnce(new Error('Payment review cancelled.'))
    await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toThrow(/cancelled/)
    const key = `jb-payer-deploy-v1:journal:${review.id}`
    const saved = JSON.parse(window.localStorage.getItem(key)!)
    window.localStorage.setItem(key, JSON.stringify({ ...saved, payments: [{ hash: PAYMENT_HASH, chainId: 999 }] }))
    expect(() => loadPayerDeployment(review.scope)).toThrow('The saved payer payments are malformed. Keep it pending.')
  })

  it('uses a stable project action scope regardless of selection or input changes', () => {
    expect(payerDeploymentScope([[10, 84], [1, 42]])).toBe(payerDeploymentScope([[1, 42], [10, 84]]))
    expect(() => buildPayerDeploymentReview({ projects: [[1, 42]], selectedChainIds: [10], account: ALICE,
      beneficiary: BENEFICIARY, owner: ADMIN, memo: '', addToBalance: false })).toThrow(/linked project/)
  })

  it('blocks a stale quoted review after its original attempt was completed and archived', async () => {
    mocks.pay.mockRejectedValueOnce(new Error('Payment review canceled.'))
    await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toThrow(/canceled/)
    const stale = loadPayerDeployment(review.scope)!
    await runPayerDeployments(stale, vi.fn(), flow)
    await finishPayerDeployment(review.scope, review.id)
    await expect(runPayerDeployments(stale, vi.fn(), flow)).rejects.toThrow(/already completed/)
    expect(mocks.post).toHaveBeenCalledTimes(1)
    expect(mocks.paymentSent).toHaveBeenCalledTimes(1)
  })

  it('finds an overlapping pending deployment through its selected project alias', async () => {
    review = makeReview([1])
    mocks.send.mockRejectedValueOnce(new Error('Wallet response lost.'))
    await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toThrow(/response lost/)
    const overlapping = makeReview([1, 10])
    const update = vi.fn()
    await expect(runPayerDeployments(overlapping, update, flow)).rejects.toThrow(/previous payer deployment/)
    expect(loadPayerDeployment(overlapping.scope)?.id).toBe(review.id)
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ id: review.id }))
    expect(mocks.send).toHaveBeenCalledTimes(1)
    expect(mocks.post).not.toHaveBeenCalled()
  })

  it('locks shared destination projects even when discovery groups use different primary scopes', async () => {
    review = makeReview([1])
    let release!: (hash: Hex) => void
    mocks.send.mockImplementationOnce(() => new Promise<Hex>(resolve => { release = resolve }))
    const first = runPayerDeployments(review, vi.fn(), flow)
    await vi.waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1))
    await expect(runPayerDeployments(makeReview([1, 10]), vi.fn(), flow)).rejects.toThrow(/already being processed/)
    release(hashFor(1))
    await first
    expect(mocks.post).not.toHaveBeenCalled()
  })
})

describe('direct and Safe payer recovery', () => {
  it('preserves a legacy direct testnet review and resumes receipts without cloning a successful earlier chain again', async () => {
    review = { ...makeReview([11155111, 11155420]), transport: 'direct' }
    mocks.waitReceipt.mockRejectedValue(new Error('Receipt unavailable.'))
    mocks.getReceipt.mockRejectedValue(new Error('Receipt unavailable.'))
    await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toThrow(/unavailable/)
    mocks.waitReceipt.mockImplementation(async (chain: number) => receipt(chain))
    mocks.getReceipt.mockImplementation(async (chain: number) => receipt(chain))
    expect(mocks.send).toHaveBeenCalledTimes(1)
    const saved = loadPayerDeployment(review.scope)!
    expect(saved.outcomes[0]).toMatchObject({ state: 'submitted', hash: hashFor(11155111) })
    await runPayerDeployments(saved, vi.fn(), flow)
    expect(mocks.send.mock.calls.map(args => args[0])).toEqual([11155111, 11155420])
    expect(mocks.post).not.toHaveBeenCalled()
    expect(mocks.paymentSent).not.toHaveBeenCalled()
  })

  it('keeps an ambiguous direct send pending and never advances to another chain', async () => {
    review = { ...makeReview([11155111, 11155420]), transport: 'direct' }
    mocks.send.mockRejectedValueOnce(new Error('Wallet send response lost.'))
    await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toThrow(/response lost/)
    const saved = loadPayerDeployment(review.scope)!
    expect(saved.outcomes[0].state).toBe('sending')
    // The SDK holds the lost reply: shown with its line (and its exit when due), never sent again.
    const shown = await runPayerDeployments(saved, vi.fn(), flow).catch(error => error)
    expect(shown).toMatchObject({ name: 'SavedAttemptShownError', message: expect.stringMatching(/without returning a hash/) })
    // The page shows the SDK's hold of it, whose exit comes when due: never a permanent refusal.
    const { savedAttempts } = await import('@/lib/write-holds')
    const { publicClient } = await import('@/lib/wallet-core')
    await expect(savedAttempts.recover(shown.attempt, publicClient(11155111) as never)).resolves.toMatchObject({ status: 'held' })
    expect(mocks.send).toHaveBeenCalledTimes(1)
    await expect(finishPayerDeployment(review.scope, review.id)).rejects.toThrow(/Resolve the existing/)
  })

  it('does not open the direct wallet if the send journal cannot be saved', async () => {
    review = makeReview([1])
    const original = storage.setItem.getMockImplementation() as (key: string, value: string) => void
    storage.setItem.mockImplementation((key: string, value: string) => {
      if (key.includes('journal:') && JSON.parse(value).outcomes[0].state === 'sending') throw new Error('Storage blocked.')
      original(key, value)
    })
    await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toThrow(/browser storage/)
    expect(mocks.send).not.toHaveBeenCalled()
    expect(loadPayerDeployment(review.scope)?.outcomes[0].state).toBe('ready')
  })

  it('keeps the direct attempt retryable when alias verification fails before opening the wallet', async () => {
    review = makeReview([1])
    let failAliases = false
    const original = storage.setItem.getMockImplementation() as (key: string, value: string) => void
    storage.setItem.mockImplementation((key: string, value: string) => {
      if (key.includes('alias:') && failAliases) throw new Error('Alias storage blocked.')
      original(key, value)
    })
    mocks.simulate.mockImplementationOnce(async () => {
      failAliases = true
      return encodeAbiParameters([{ type: 'address' }], [PAYER])
    })
    await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toThrow(/browser storage/)
    expect(mocks.send).not.toHaveBeenCalled()
    expect(loadPayerDeployment(review.scope)?.outcomes[0].state).toBe('ready')
  })

  it('keeps a success the SDK settled but could not authenticate settled: a disagreeing receipt never fails it or deploys again', async () => {
    review = makeReview([1])
    mocks.send.mockRejectedValueOnce(new Error('Wallet send response lost.'))
    await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toThrow(/response lost/)
    const saved = loadPayerDeployment(review.scope)!
    expect(saved.outcomes[0].state).toBe('sending')
    // The hold settled it as a success its clone proof could not yet read.
    mocks.recovered = { status: 'done', result: 'success', authenticated: false, hash: hashFor(1), reason: 'Clone unreadable.' }
    // A receipt read that disagrees: reverted.
    mocks.getReceipt.mockImplementation(async () => ({ ...receipt(1), status: 'reverted' }))
    await expect(runPayerDeployments(saved, vi.fn(), flow)).rejects.toThrow(/still confirming/)
    const settled = loadPayerDeployment(review.scope)!
    expect(settled.outcomes[0]).toMatchObject({ state: 'submitted', hash: hashFor(1), settled: true })
    // Resumed with the SDK's recovery real again: still followed, never failed, never sent again.
    mocks.recovered = undefined
    await expect(runPayerDeployments(settled, vi.fn(), flow)).rejects.toThrow(/still confirming/)
    expect(loadPayerDeployment(review.scope)!.outcomes[0]).toMatchObject({ state: 'submitted', hash: hashFor(1), settled: true })
    expect(mocks.send).toHaveBeenCalledTimes(1)
    // Once its receipt and clone read, it is verified.
    mocks.getReceipt.mockImplementation(async (chain: number) => receipt(chain))
    const done = await runPayerDeployments(loadPayerDeployment(review.scope)!, vi.fn(), flow)
    expect(done.outcomes[0]).toMatchObject({ state: 'verified', hash: hashFor(1), payer: PAYER })
    expect(mocks.send).toHaveBeenCalledTimes(1)
  })

  it('shows a success the SDK settled without its transaction as confirming, never deploying again', async () => {
    review = makeReview([1])
    mocks.send.mockRejectedValueOnce(new Error('Wallet send response lost.'))
    await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toThrow(/response lost/)
    mocks.recovered = { status: 'done', result: 'success', authenticated: false, reason: 'Proven by another tab.' }
    await expect(runPayerDeployments(loadPayerDeployment(review.scope)!, vi.fn(), flow))
      .rejects.toMatchObject({ name: 'SavedAttemptShownError', message: expect.stringMatching(/still confirming/) })
    expect(loadPayerDeployment(review.scope)!.outcomes[0].state).toBe('sending')
    expect(mocks.send).toHaveBeenCalledTimes(1)
  })

  it('rechecks a canonical direct revert before a reviewed retry and keeps its failed transaction history', async () => {
    review = makeReview([1])
    const originalTransaction = await mocks.getTransaction(1)
    let reverted = true
    let currentHash = hashFor(1)
    mocks.getTransaction.mockImplementation(async () => ({ ...originalTransaction, hash: currentHash }))
    mocks.getReceipt.mockImplementation(async () => ({ ...receipt(1), transactionHash: currentHash, status: reverted ? 'reverted' : 'success' }))
    await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toThrow(/verified successful receipt/)
    const failed = loadPayerDeployment(review.scope)!
    expect(failed.outcomes[0]).toMatchObject({ state: 'failed', failedHashes: [hashFor(1)] })
    mocks.getBlock.mockResolvedValueOnce({ hash: PAYMENT_HASH })
    await expect(runPayerDeployments(failed, vi.fn(), flow)).rejects.toThrow(/revert is no longer canonical/)
    expect(mocks.send).toHaveBeenCalledTimes(1)
    mocks.send.mockImplementationOnce(async () => { reverted = false; currentHash = PAYMENT_HASH; return currentHash })
    const result = await runPayerDeployments(failed, vi.fn(), flow)
    expect(result.phase).toBe('complete')
    expect(result.outcomes[0]).toMatchObject({ hash: PAYMENT_HASH, failedHashes: [hashFor(1)] })
    expect(mocks.send).toHaveBeenCalledTimes(2)
  })

  it('tracks a Safe proposal hash separately and proves its exact factory execution before advancing', async () => {
    mocks.safe = true
    review = makeReview([1, 10])
    mocks.waitSafe.mockRejectedValueOnce(new Error('Safe confirmation pending.'))
    await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toThrow(/Safe confirmation pending/)
    const saved = loadPayerDeployment(review.scope)!
    expect(saved.transport).toBe('safe')
    expect(saved.outcomes[0]).toMatchObject({ state: 'submitted', safeProposalHash: SAFE_PROPOSAL })
    expect(mocks.waitReceipt).not.toHaveBeenCalled()
    await runPayerDeployments(saved, vi.fn(), flow)
    expect(mocks.send.mock.calls.map(args => args[0])).toEqual([1, 10])
    expect(mocks.post).not.toHaveBeenCalled()
  })

  it("looks for a Safe deployment's execution for a minute with the flow's signal, and says it is still pending when the look ends", async () => {
    mocks.safe = true
    review = makeReview([1, 10])
    const page = new AbortController()
    mocks.waitSafe.mockRejectedValueOnce(new DOMException('Safe execution wait aborted', 'AbortError'))
    await expect(runPayerDeployments(review, vi.fn(), page.signal)).rejects.toThrow(SAFE_PAYER_PENDING)
    expect(mocks.waitSafe).toHaveBeenCalledWith(1, SAFE_PROPOSAL, { signal: page.signal, lookMs: 60_000 })
    expect(loadPayerDeployment(review.scope)!.outcomes[0]).toMatchObject({ state: 'submitted', safeProposalHash: SAFE_PROPOSAL })
    expect(mocks.waitReceipt).not.toHaveBeenCalled()
  })

  it('ends a Safe deployment wait with its flow, leaving the deployment submitted', async () => {
    mocks.safe = true
    review = makeReview([1, 10])
    const page = new AbortController()
    mocks.waitSafe.mockImplementationOnce(async () => {
      page.abort()
      throw new DOMException('Safe execution wait aborted', 'AbortError')
    })
    await expect(runPayerDeployments(review, vi.fn(), page.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(loadPayerDeployment(review.scope)!.outcomes[0]).toMatchObject({ state: 'submitted', safeProposalHash: SAFE_PROPOSAL })
    expect(mocks.send).toHaveBeenCalledTimes(1)
  })

  it('rejects a Safe service mapping to an identical factory call from another Safe proposal', async () => {
    mocks.safe = true
    review = makeReview([1, 10])
    mocks.getReceipt.mockImplementationOnce(async (chain: number) => {
      const wrong = receipt(chain)
      wrong.logs.at(-1)!.topics[1] = PAYMENT_HASH
      return wrong
    })
    await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toThrow(/exact original Safe payer proposal/)
    expect(mocks.send).toHaveBeenCalledTimes(1)
    const saved = loadPayerDeployment(review.scope)!
    expect(saved.outcomes[0]).toMatchObject({ state: 'submitted', safeProposalHash: SAFE_PROPOSAL })
    await runPayerDeployments(saved, vi.fn(), flow)
    expect(mocks.send.mock.calls.map(args => args[0])).toEqual([1, 10])
  })

  it('recovers an executed Safe payer on an unhosted chain using its saved block floor and exact success log', async () => {
    mocks.safe = true
    review = makeReview([11155420])
    mocks.send.mockImplementationOnce(async () => {
      expect(loadPayerDeployment(review.scope)?.outcomes[0]).toMatchObject({ state: 'sending', fromBlock: '100' })
      return SAFE_PROPOSAL
    })
    mocks.waitSafe.mockRejectedValue(new Error('Safe does not host a transaction service on this chain.'))
    await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toThrow(/does not host/)
    const saved = loadPayerDeployment(review.scope)!
    expect(saved.outcomes[0]).toMatchObject({ state: 'submitted', safeProposalHash: SAFE_PROPOSAL, fromBlock: '100' })
    expect(mocks.waitReceipt).not.toHaveBeenCalled()
    mocks.getBlockNumber.mockResolvedValue(200n)
    mocks.getLogs.mockResolvedValue([{
      address: ALICE, data: `0x${'00'.repeat(32)}`, transactionHash: hashFor(11155420),
      topics: [keccak256(stringToHex('ExecutionSuccess(bytes32,uint256)')), SAFE_PROPOSAL],
    }])
    const completed = await runPayerDeployments(saved, vi.fn(), flow)
    expect(completed.phase).toBe('complete')
    expect(completed.outcomes[0]).toMatchObject({ state: 'verified', hash: hashFor(11155420), safeProposalHash: SAFE_PROPOSAL, fromBlock: '100' })
    expect(mocks.getLogs).toHaveBeenLastCalledWith(11155420, { address: ALICE, fromBlock: 100n, toBlock: 200n })
    expect(mocks.waitSafe).toHaveBeenCalledTimes(1)
    expect(mocks.send).toHaveBeenCalledTimes(1)
  })

  it('reviews every direct deployment once with the fixed gas it sends', async () => {
    review = { ...makeReview([11155111, 11155420]), transport: 'direct' }
    const result = await runPayerDeployments(review, vi.fn(), flow)
    expect(result.phase).toBe('complete')
    expect(mocks.review).toHaveBeenCalledTimes(1)
    const reviewed = mocks.review.mock.calls[0][0]
    expect(reviewed.kind).toBe('transaction')
    expect(reviewed.calls).toEqual(review.calls.map(call =>
      expect.objectContaining({ chainId: call.chainId, to: JB_PROJECT_PAYER_DEPLOYER, data: call.data, gas: 1_000_000n })))
    expect(mocks.send.mock.calls.map(([chain, request]) => [chain, request.gas])).toEqual([
      [11155111, 1_000_000n],
      [11155420, 1_000_000n],
    ])
  })

  it('reviews each deployment a resumed attempt sends, with its fixed gas', async () => {
    review = { ...makeReview([11155111, 11155420]), transport: 'direct' }
    mocks.waitReceipt.mockRejectedValue(new Error('Receipt unavailable.'))
    mocks.getReceipt.mockRejectedValue(new Error('Receipt unavailable.'))
    await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toThrow(/unavailable/)
    mocks.waitReceipt.mockImplementation(async (chain: number) => receipt(chain))
    mocks.getReceipt.mockImplementation(async (chain: number) => receipt(chain))
    expect(mocks.review).toHaveBeenCalledTimes(1)
    await runPayerDeployments(loadPayerDeployment(review.scope)!, vi.fn(), flow)
    expect(mocks.review).toHaveBeenCalledTimes(2)
    expect(mocks.review.mock.calls[1][0]).toMatchObject({
      title: 'Review payer deployment',
      calls: [expect.objectContaining({ chainId: 11155420, data: review.calls[1].data, gas: 1_000_000n })],
    })
    expect(mocks.send.mock.calls.map(([chain, request]) => [chain, request.gas])).toEqual([
      [11155111, 1_000_000n],
      [11155420, 1_000_000n],
    ])
  })

  it('proposes every Safe deployment after one review with Safe gas 0', async () => {
    mocks.safe = true
    review = makeReview([1, 10])
    await runPayerDeployments(review, vi.fn(), flow)
    expect(mocks.review).toHaveBeenCalledTimes(1)
    const reviewed = mocks.review.mock.calls[0][0]
    expect(reviewed).toMatchObject({ kind: 'transaction', confirmLabel: 'Agree & continue to Safe' })
    expect(reviewed.description.endsWith(` ${SAFE_NONCE_GUIDANCE}`)).toBe(true)
    for (const call of reviewed.calls) expect(call.gas).toBeNull()
    // A Safe app signs the sent gas as safeTxGas.
    expect(mocks.send.mock.calls.map(([, request]) => request.gas)).toEqual([0n, 0n])
  })

  it('shows a relayed bundle’s raw calls without a gas the wallet never sends', async () => {
    await runPayerDeployments(review, vi.fn(), flow)
    const reviewed = mocks.review.mock.calls[0][0]
    expect(reviewed.kind).toBe('transaction')
    for (const call of reviewed.calls) {
      expect(call.gas).toBeNull()
      expect(call.safeTxGas).toBeNull()
    }
  })

  it('requires the reviewed wallet to remain connected before saving or sending', async () => {
    mocks.review.mockImplementationOnce(async () => { mocks.address = ADMIN })
    await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toThrow(/wallet that reviewed/)
    expect(mocks.post).not.toHaveBeenCalled()
    expect(mocks.send).not.toHaveBeenCalled()
  })
})

describe('exact payer destination proof', () => {
  it('rejects altered calldata, foreign deployment logs, and noncanonical receipts', async () => {
    const transaction = await mocks.getTransaction(1)
    mocks.getTransaction.mockResolvedValueOnce({ ...transaction, input: '0x1234' })
    await expect(verifyPayerDeployment(review.calls[0], hashFor(1))).rejects.toThrow(/reviewed factory call/)
    const wrongEmitter = receipt(1)
    wrongEmitter.logs[0].address = ADMIN
    mocks.getReceipt.mockResolvedValueOnce(wrongEmitter)
    await expect(verifyPayerDeployment(review.calls[0], hashFor(1))).rejects.toThrow(/exact payer deployment event/)
    mocks.getBlock.mockResolvedValueOnce({ hash: PAYMENT_HASH })
    await expect(verifyPayerDeployment(review.calls[0], hashFor(1))).rejects.toThrow(/no longer canonical/)
  })

  it('rejects an event for another beneficiary and a wrong clone implementation', async () => {
    const wrong = receipt(1)
    const event = jbProjectPayerDeployerAbi.find(item => item.type === 'event')!
    wrong.logs[0].data = encodeAbiParameters(event.inputs.filter(input => !input.indexed), [BigInt(projectId), ADMIN,
      'Treasury support', '0x', false, directoryFor(1), ADMIN, EXECUTOR])
    mocks.getReceipt.mockResolvedValueOnce(wrong)
    await expect(verifyPayerDeployment(review.calls[0], hashFor(1))).rejects.toThrow(/exact payer deployment event/)
    mocks.getCode.mockResolvedValueOnce('0x1234')
    await expect(verifyPayerDeployment(review.calls[0], hashFor(1))).rejects.toThrow(/expected clone/)
  })

  it('archives a complete attempt only after rechecking every original deployment', async () => {
    await runPayerDeployments(review, vi.fn(), flow)
    mocks.getBlock.mockResolvedValueOnce({ hash: PAYMENT_HASH })
    await expect(finishPayerDeployment(review.scope, review.id)).rejects.toThrow(/no longer canonical/)
    expect(loadPayerDeployment(review.scope)).not.toBeNull()
    await finishPayerDeployment(review.scope, review.id)
    expect(loadPayerDeployment(review.scope)).toBeNull()
    expect(storage.setItem).toHaveBeenCalledWith(expect.stringContaining('journal:'), expect.stringContaining('\"archived\":true'))
  })

  it('does not let stale completed UI archive a newer attempt that replaced the project aliases', async () => {
    review = makeReview([1])
    const old = review
    await runPayerDeployments(old, vi.fn(), flow)
    await finishPayerDeployment(old.scope, old.id)
    review = makeReview([1])
    await runPayerDeployments(review, vi.fn(), flow)
    await expect(finishPayerDeployment(old.scope, old.id)).rejects.toThrow(/Resolve the existing/)
    expect(loadPayerDeployment(old.scope)?.id).toBe(review.id)
    expect(loadPayerDeployment(old.scope)?.archived).not.toBe(true)
  })

  it('rebuilds the exact deployment request from the frozen settings', () => {
    expect(payerDeploymentRequest(review.calls[1])).toMatchObject({ address: JB_PROJECT_PAYER_DEPLOYER,
      chainId: 10, args: [BigInt(projectId + 1), BENEFICIARY, 'Treasury support', '0x', false, ADMIN] })
  })
})

describe('paying a reverted payer quote again', () => {
  const SECOND_PAYMENT = `0x${'5c'.repeat(32)}` as Hex

  /** relayrPay that sends the payment and reports it reverted onchain. */
  const revertingPay = async ({ payment, bundleUuid, destinationChainIds, sent = [], onSending, onSent }: Parameters<typeof relayrPay>[0]) => {
    const details = relayrPaymentDetails(payment, { bundleUuid, destinationChainIds })
    await onSending?.(details)
    mocks.paymentSent()
    await onSent?.([...sent, sentRelayrPayment(details, PAYMENT_HASH)])
    throw new RelayrPaymentRevertedError('The Relayr funding transaction reverted onchain.', PAYMENT_HASH, payment.chain)
  }

  it('pays the same quote again on the same chain, naming every payment it sent', async () => {
    mocks.pay.mockImplementationOnce(revertingPay)
    await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toThrow('The Relayr funding transaction reverted onchain.')
    const reverted = loadPayerDeployment(review.scope)!
    expect(reverted).toMatchObject({ phase: 'payment-reverted', paymentHash: PAYMENT_HASH,
      payments: [expect.objectContaining({ hash: PAYMENT_HASH, chainId: 1, bundleUuid: BUNDLE })] })
    const pay = mocks.pay.getMockImplementation()!
    let held: PayerDeploymentSession | null = null
    mocks.pay.mockImplementationOnce(async (options: Parameters<typeof relayrPay>[0]) => pay({ ...options,
      onSending: async (details: RelayrPaymentDetails) => { await options.onSending?.(details); held = loadPayerDeployment(review.scope) } }))
    const result = await runPayerDeployments(reverted, vi.fn(), flow)
    expect(result.phase).toBe('complete')
    expect(held).toMatchObject({ phase: 'payment-sending', payments: [expect.objectContaining({ hash: PAYMENT_HASH })] })
    expect(held!.paymentHash).toBeUndefined()
    expect(mocks.post).toHaveBeenCalledTimes(1)
    expect(mocks.funding).toHaveBeenCalledTimes(1)
    expect(mocks.pay).toHaveBeenCalledTimes(2)
    expect(mocks.pay.mock.calls[1][0]).toMatchObject({ payment: { chain: 1 }, bundleUuid: BUNDLE,
      sent: [expect.objectContaining({ hash: PAYMENT_HASH })] })
  })

  it('keeps a saved quote pending whose payment names a deadline its calldata does not pay until', async () => {
    mocks.pay.mockImplementationOnce(revertingPay)
    await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toThrow(/reverted onchain/)
    const key = `jb-payer-deploy-v1:journal:${review.id}`
    const saved = JSON.parse(window.localStorage.getItem(key)!)
    window.localStorage.setItem(key, JSON.stringify({ ...saved, payments: [{ ...saved.payments[0], deadline: '1' }] }))
    expect(() => loadPayerDeployment(review.scope)).toThrow('The saved payer payments are malformed. Keep it pending.')
  })

  it('proves a quote another payment funded after its own payment reverted, and never pays it again', async () => {
    mocks.pay.mockImplementationOnce(revertingPay)
    await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toThrow(/reverted onchain/)
    // Another payment funded the bundle, and Relayr ran it.
    vi.mocked(fetch).mockImplementation(async () => new Response(JSON.stringify({ bundle_uuid: BUNDLE,
      payment_received: true, transactions: records() }), { status: 200 }))
    const progress = vi.fn()
    await expect(runPayerDeployments(loadPayerDeployment(review.scope)!, vi.fn(), flow, progress)).resolves.toMatchObject({
      phase: 'complete', feeReceipt: { hash: PAYMENT_HASH, status: 'reverted' },
    })
    expect(progress.mock.calls.map(([event]) => event)).toEqual(expect.arrayContaining([
      expect.objectContaining({ phase: 'executing', paymentStatus: 'reverted', receiptConfirmed: false, paymentHash: PAYMENT_HASH }),
    ]))
    expect(mocks.pay).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledWith(`https://api.relayr.ba5ed.com/v1/bundle/${BUNDLE}`, expect.objectContaining({ cache: 'no-store' }))
  })

  describe('once its quote expired (ruling R104)', () => {
    const WAITING = 'This Relayr quote expired after its payment reverted. A new quote needs its deadline final onchain and Relayr to report nothing ran; try again in a few minutes.'

    /**
     * The payment reverts, and its quote's deadline passes on the clock and,
     * `finalizedPast` seconds later, at the finalized block. Relayr reports
     * the bundle unpaid with every call pending.
     */
    async function expired(finalizedPast = 1) {
      mocks.pay.mockImplementationOnce(revertingPay)
      await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toThrow(/reverted onchain/)
      const sent = loadPayerDeployment(review.scope)!.payments![0]
      const transaction = mocks.getTransaction.getMockImplementation()!
      const receipt = mocks.getReceipt.getMockImplementation()!
      mocks.getTransaction.mockImplementation(async (chain: number, args: { hash: Hex }) => args.hash === PAYMENT_HASH
        ? { hash: PAYMENT_HASH, chainId: 1, from: ALICE, to: sent.target, input: sent.calldata, value: BigInt(sent.amount),
          blockHash: BLOCK, blockNumber: 100n }
        : transaction(chain, args))
      mocks.getReceipt.mockImplementation(async (chain: number, args: { hash: Hex }) => args.hash === PAYMENT_HASH
        ? { transactionHash: PAYMENT_HASH, to: sent.target, blockHash: BLOCK, blockNumber: 100n, status: 'reverted' }
        : receipt(chain, args))
      vi.spyOn(Date, 'now').mockReturnValue((Number(sent.deadline) + 1) * 1_000)
      mocks.getBlock.mockImplementation(async (_chain: number, args?: { blockTag?: string }) => args?.blockTag === 'finalized'
        ? { number: 100n, hash: BLOCK, timestamp: BigInt(Number(sent.deadline) + finalizedPast) }
        : { hash: BLOCK })
      vi.mocked(fetch).mockImplementation(async () => new Response(JSON.stringify({ bundle_uuid: BUNDLE, payment_received: false,
        transactions: records().map(({ status: _, ...record }) => ({ ...record, status: { state: 'Pending' } })) }), { status: 200 }))
    }

    it('quotes the same raw calls again once nothing can fund the reverted quote', async () => {
      await expired()
      await expect(runPayerDeployments(loadPayerDeployment(review.scope)!, vi.fn(), flow)).resolves.toMatchObject({ phase: 'complete' })
      expect(mocks.post).toHaveBeenCalledTimes(2)
      expect(mocks.post.mock.calls[1][0]).toEqual(mocks.post.mock.calls[0][0])
      expect(mocks.funding).toHaveBeenCalledTimes(2)
      expect(mocks.pay.mock.calls[1][0].sent).toEqual([])
    })

    it('keeps the quote when its saved options are not a list', async () => {
      await expired()
      const key = `jb-payer-deploy-v1:journal:${review.id}`
      const saved = JSON.parse(window.localStorage.getItem(key)!)
      window.localStorage.setItem(key, JSON.stringify({ ...saved, quote: { ...saved.quote, payment_info: {} } }))
      await expect(runPayerDeployments(loadPayerDeployment(review.scope)!, vi.fn(), flow)).rejects.toThrow(WAITING)
      expect(mocks.post).toHaveBeenCalledTimes(1)
      expect(mocks.pay).toHaveBeenCalledTimes(1)
    })

    it('keeps the quote while its deadline is not past the finalized block', async () => {
      await expired(0)
      await expect(runPayerDeployments(loadPayerDeployment(review.scope)!, vi.fn(), flow)).rejects.toThrow(WAITING)
      expect(loadPayerDeployment(review.scope)).toMatchObject({ phase: 'payment-reverted',
        payments: [expect.objectContaining({ hash: PAYMENT_HASH })] })
      expect(mocks.post).toHaveBeenCalledTimes(1)
      expect(mocks.pay).toHaveBeenCalledTimes(1)
    })
  })

  it('keeps a declined retry on the retry rule, never back to a fresh choice', async () => {
    mocks.pay.mockImplementationOnce(revertingPay)
    await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toThrow(/reverted onchain/)
    mocks.pay.mockImplementationOnce(async ({ payment, bundleUuid, destinationChainIds, onSending, onUnsent }: Parameters<typeof relayrPay>[0]) => {
      await onSending?.(relayrPaymentDetails(payment, { bundleUuid, destinationChainIds }))
      await onUnsent?.()
      throw Object.assign(new Error('User rejected'), { code: 4001 })
    })
    await expect(runPayerDeployments(loadPayerDeployment(review.scope)!, vi.fn(), flow)).rejects.toThrow('User rejected')
    expect(loadPayerDeployment(review.scope)).toMatchObject({ phase: 'payment-reverted',
      payments: [expect.objectContaining({ hash: PAYMENT_HASH })] })
    expect(mocks.funding).toHaveBeenCalledTimes(1)
  })

  it('finds a payment that reverted while the app was away, and pays again only on the retry rule', async () => {
    mocks.pay.mockImplementationOnce(async ({ payment, bundleUuid, destinationChainIds, onSending, onSent }: Parameters<typeof relayrPay>[0]) => {
      const details = relayrPaymentDetails(payment, { bundleUuid, destinationChainIds })
      await onSending?.(details)
      await onSent?.([sentRelayrPayment(details, PAYMENT_HASH)])
      throw new RelayrPaymentSubmittedError(PAYMENT_HASH, payment.chain)
    })
    await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toThrow(/cannot be confirmed yet/)
    expect(loadPayerDeployment(review.scope)?.phase).toBe('executing')
    // The funding chain holds the reviewed payment, reverted.
    const sent = loadPayerDeployment(review.scope)!.payments![0]
    const transaction = mocks.getTransaction.getMockImplementation()!
    const receipt = mocks.getReceipt.getMockImplementation()!
    const payment = { hash: PAYMENT_HASH, chainId: 1, from: ALICE, to: sent.target, input: sent.calldata, value: BigInt(sent.amount),
      blockHash: BLOCK, blockNumber: 100n }
    mocks.getTransaction.mockImplementation(async (chain: number, args: { hash: Hex }) => args.hash === PAYMENT_HASH ? payment : transaction(chain, args))
    mocks.getReceipt.mockImplementation(async (chain: number, args: { hash: Hex }) => args.hash === PAYMENT_HASH
      ? { transactionHash: PAYMENT_HASH, to: sent.target, blockHash: BLOCK, blockNumber: 100n, status: 'reverted' }
      : receipt(chain, args))
    await expect(runPayerDeployments(loadPayerDeployment(review.scope)!, vi.fn(), flow)).rejects.toMatchObject({ name: 'RelayrPaymentRevertedError' })
    expect(loadPayerDeployment(review.scope)?.phase).toBe('payment-reverted')
    expect(mocks.poll).not.toHaveBeenCalled()
    mocks.pay.mockImplementationOnce(async ({ payment: option, bundleUuid, destinationChainIds, sent: previous = [], onSending, onSent }: Parameters<typeof relayrPay>[0]) => {
      const details = relayrPaymentDetails(option, { bundleUuid, destinationChainIds })
      await onSending?.(details)
      const payments = [...previous, sentRelayrPayment(details, SECOND_PAYMENT)]
      await onSent?.(payments)
      return { hash: SECOND_PAYMENT, payments }
    })
    await expect(runPayerDeployments(loadPayerDeployment(review.scope)!, vi.fn(), flow)).resolves.toMatchObject({ phase: 'complete' })
    expect(mocks.pay.mock.calls[1][0].sent).toEqual([expect.objectContaining({ hash: PAYMENT_HASH })])
  })
})

it('shared raw lifecycle rechecks the owner before publishing and again before funding', async () => {
  const { runRawRelayrLifecycle } = await import('@/lib/raw-relayr-lifecycle')
  review = makeReview()
  const reverify = vi.fn().mockResolvedValue(undefined)
  mocks.post.mockImplementation(async (entries: RelayrEntry[]) => {
    expect(reverify).toHaveBeenCalledTimes(1)
    return quoteFor(entries)
  })
  mocks.paymentSent.mockImplementation(() => { expect(reverify).toHaveBeenCalledTimes(2) })
  await runRawRelayrLifecycle({ session: review,
    entries: review.calls.map(call => ({ chain: call.chainId, target: JB_PROJECT_PAYER_DEPLOYER, data: call.data, value: '0' })),
    saveState: vi.fn(), assertAccount: vi.fn(), reverify, locks: [],
  })
  expect(reverify).toHaveBeenCalledTimes(2)
  expect(mocks.paymentSent).toHaveBeenCalledOnce()
})


describe('payer final wallet context', () => {
  for (const viaSafe of [false, true]) {
    it.each(['account', 'chain', 'disconnected', 'view-as', 'route'] as const)(`restores the ready intent after %s changes in ${viaSafe ? 'Safe' : 'direct'} persistence`, async drift => {
      mocks.safe = viaSafe
      review = makeReview([1])
      let changed = false
      const update = (session: PayerDeploymentSession) => {
        if (changed || session.outcomes[0].state !== 'sending') return
        changed = true
        if (drift === 'account') mocks.address = ADMIN
        if (drift === 'chain') mocks.chainId = 10
        if (drift === 'disconnected') mocks.address = '' as Address
        if (drift === 'view-as') setViewAs(ADMIN)
        if (drift === 'route') mocks.safe = !viaSafe
      }
      try {
        await expect(runPayerDeployments(review, update, flow)).rejects.toThrow()
        expect(changed).toBe(true)
        expect(mocks.send).not.toHaveBeenCalled()
        const saved = loadPayerDeployment(review.scope)!
        expect(saved.outcomes[0].state).toBe('ready')
        mocks.address = ALICE; mocks.chainId = 1; mocks.connectorUid = 'wallet-a'; mocks.safe = viaSafe; clearViewAs()
        await expect(runPayerDeployments(saved, vi.fn(), flow)).resolves.toMatchObject({ phase: 'complete' })
        expect(mocks.send).toHaveBeenCalledExactlyOnceWith(1, expect.objectContaining({ chain: { id: 1 } }))
      } finally { clearViewAs() }
    })
  }
})

it('requires durable storage before reconciling a matching submitted funding error', async () => {
  const { runRawRelayrLifecycle } = await import('@/lib/raw-relayr-lifecycle')
  review = makeReview()
  mocks.paymentSent.mockReset()
  const pay = mocks.pay.getMockImplementation()!
  mocks.pay.mockImplementationOnce(async args => {
    await pay(args)
    throw new RelayrPaymentSubmittedError(PAYMENT_HASH, args.payment.chain)
  })
  const saveState = vi.fn((session: PayerDeploymentSession, beforeWrite?: boolean) => {
    if (session.phase === 'executing' && beforeWrite) throw new Error('Recovery storage unavailable.')
  })
  await expect(runRawRelayrLifecycle({ session: review,
    entries: review.calls.map(call => ({ chain: call.chainId, target: JB_PROJECT_PAYER_DEPLOYER, data: call.data, value: '0' })),
    saveState, assertAccount: vi.fn(), reverify: vi.fn(), locks: [],
  })).rejects.toThrow('Recovery storage unavailable.')
  expect(saveState).toHaveBeenLastCalledWith(review, true)
  expect(mocks.poll).not.toHaveBeenCalled()
  expect(mocks.pay).toHaveBeenCalledOnce()
})

describe('a Safe payer deployment the journal saved without its proposal', () => {
  it('is proven by its clone once the SDK hold settled the execution, so recovery follows it instead of a dead end', async () => {
    mocks.safe = true
    review = makeReview([1])
    // The Safe app took the proposal, but its reply never reached the journal.
    mocks.send.mockRejectedValueOnce(new Error('Safe reply lost.'))
    await expect(runPayerDeployments(review, vi.fn(), flow)).rejects.toThrow(/reply lost/)
    const saved = loadPayerDeployment(review.scope)!
    expect(saved.outcomes[0]).toMatchObject({ state: 'sending' })
    expect(saved.outcomes[0].safeProposalHash).toBeUndefined()
    // The execution the hold settled authenticates as this deployment by its exact clone.
    const proof = await payerAttemptOf(saved, 0).authenticate(hashFor(1))
    expect(proof).toEqual({ result: 'proven', value: PAYER })
  })
})
