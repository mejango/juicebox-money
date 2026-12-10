import { decodeFunctionData, encodeFunctionData, toEventSelector, zeroAddress, type Address, type Hex } from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  account: undefined as Address | undefined,
  chainId: 1,
  /** The chain Relayr's quote takes payment on. */
  paymentChain: 1,
  connectorUid: 'wallet-a',
  client: {
    call: vi.fn(),
    request: vi.fn(),
    estimateGas: vi.fn(),
    readContract: vi.fn(),
    waitForTransactionReceipt: vi.fn(),
    getTransaction: vi.fn(),
    getTransactionReceipt: vi.fn(),
    getBlock: vi.fn(),
    getBlockNumber: vi.fn(),
    getCode: vi.fn(),
  },
  wallet: { chain: { id: 1 }, signTypedData: vi.fn(), sendTransaction: vi.fn() },
  getAccount: vi.fn(),
  connectedWallet: vi.fn(),
  requireReview: vi.fn(),
  chooseFunding: vi.fn(),
  runSafeCalls: vi.fn(),
  findPendingSafeAppProposal: vi.fn(),
  readAuthorityIdentity: vi.fn(),
  readMatchingAuthorityIdentities: vi.fn(),
  isSafeConnection: vi.fn(),
  waitForSafeExecutionHash: vi.fn(),
}))

vi.mock('@wagmi/core', () => ({
  getAccount: mocks.getAccount,
  getPublicClient: () => mocks.client,
}))
vi.mock('@/providers/Providers', () => ({
  wagmiConfig: {},
  SUPPORTED_CHAINS: [
    { id: 1, name: 'Ethereum' },
    { id: 10, name: 'Optimism' },
    { id: 8453, name: 'Base' },
  ],
}))
vi.mock('@/lib/wallet-core', () => ({
  publicClient: () => mocks.client,
  connectedWallet: mocks.connectedWallet,
}))
vi.mock('@/lib/transaction-review', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/transaction-review')>()),
  requireFundingChainSelection: mocks.chooseFunding,
}))
vi.mock('@/lib/reviewed-send', () => ({ reviewedSendDeps: {} }))
/** Core's review, plans and held sends over this test's wallet and node; each review goes to `requireReview`. */
vi.mock('@/lib/preload-review', async () => {
  const { coreReviews, fakeEngine } = await import('../support/core-review')
  const { writeHolds } = await import('@/lib/write-holds')
  coreReviews.answer.mockImplementation(async model => { await mocks.requireReview(model); return true })
  const engine = fakeEngine({
    safe: () => mocks.isSafeConnection(),
    switchChain: async chainId => { await mocks.connectedWallet(chainId, {}) },
    send: async ({ chainId, to, data, value, gas }) =>
      mocks.wallet.sendTransaction({ account: mocks.account, chain: { id: chainId }, to, data, value, gas }),
    sign: async typedData => mocks.wallet.signTypedData({ account: mocks.account, ...typedData }),
    hold: { holds: writeHolds, client: () => mocks.client },
  })
  return { loadReviewEngine: () => engine, loadReviewedSendDeps: async () => ({}) }
})
vi.mock('@/lib/safe', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/safe')>()),
  runSafeCalls: mocks.runSafeCalls,
}))
vi.mock('@/lib/cross-chain-authority', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/cross-chain-authority')>()),
  readMatchingAuthorityIdentities: mocks.readMatchingAuthorityIdentities,
}))
vi.mock('@bananapus/nana-sdk-core/safe', async importOriginal => ({
  ...(await importOriginal<typeof import('@bananapus/nana-sdk-core/safe')>()),
  readAuthorityIdentity: mocks.readAuthorityIdentity,
}))
vi.mock('@/lib/safe-connector', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/safe-connector')>()),
  isSafeConnection: mocks.isSafeConnection,
  findPendingSafeAppProposal: mocks.findPendingSafeAppProposal,
  SAFE_NONCE_GUIDANCE: 'Choose the correct Safe nonce.',
  waitForSafeExecutionHash: mocks.waitForSafeExecutionHash,
}))

import type { JBChainId } from '@bananapus/nana-sdk-core'
import type { ReviewModel } from '@bananapus/nana-sdk-core/review'
import { canonicalSafeTxHash, SAFE_EXEC_ABI } from '@bananapus/nana-sdk-core/safe-service'
import { buildRulesetConfiguration } from '@bananapus/nana-sdk-core/v6'
import { listedHeld } from '../support/held-chain'
import { modelNode } from '../support/chain-node'
import { orderedCallsScope, runAuthorityCalls, type AuthorityCall, type AuthorityProgress } from '@/lib/authority'
import { loadReviewEngine } from '@/lib/preload-review'
import { reviewedSendDeps } from '@/lib/reviewed-send'
import { clearViewAs, setViewAs } from '@/lib/viewAs'
import { projectBatchScope, runProjectBatch, type ProjectBatchCall } from '@/lib/project-batch'
import { clearRelayrPendingSession, listRelayrPendingScopes, relayrCallsScope, saveRelayrPendingSession } from '@/lib/relayr'
import { buildQueueRulesetsAuthorityCall } from '@/lib/transaction-builders'

/** A flow that never ends, for runs whose signal is not under test. */
const flow = new AbortController().signal

const ALICE = '0x1111111111111111111111111111111111111111' as Address
const TARGET = '0x3333333333333333333333333333333333333333' as Address
const SAFE = '0x4444444444444444444444444444444444444444' as Address
const CONTROLLER = '0x5555555555555555555555555555555555555555' as Address
const OTHER_CONTROLLER = '0x6666666666666666666666666666666666666666' as Address
const HASH = `0x${'ab'.repeat(32)}` as Hex
const DESTINATION_HASH = `0x${'cd'.repeat(32)}` as Hex
const SECOND_DESTINATION_HASH = `0x${'ef'.repeat(32)}` as Hex
const BUNDLE_UUID = '01234567-89ab-cdef-0123-456789abcdef'
const TX_UUIDS = [
  'fedcba98-7654-3210-fedc-ba9876543210',
  'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
]
const PAYMENT_ADDRESS = '0x1c05f7841379d4393574c0ffa17908ec40ffd97d' as Address
const NATIVE_TOKEN = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee' as Address
/** Quotes pay within minutes, well before the 2-hour signed requests stop running. */
const PAYMENT_DEADLINE = Math.floor(Date.now() / 1000) + 600
const PAYMENT_CALLDATA = `0x103903a7${BUNDLE_UUID.replaceAll('-', '').padEnd(64, '0')}${BigInt(PAYMENT_DEADLINE).toString(16).padStart(64, '0')}` as Hex
const PAYMENT_RUNTIME = '0x608060405260043610156010575f80fd5b5f3560e01c63103903a7146022575f80fd5b604036600319011260ef576004356fffffffffffffffffffffffffffffffff19811680910360ef5760243564ffffffffff811680910360ef5780421160ce575f341560c6575b5f8080809373755ff2f75a0a586ecfa2b9a3c959cb662458a1053491f11560bb5760407fb96b060a9c075a83da0cf1f9405deeb5df21df681a762de16c3d5eaf99531cd8918151903482526020820152a2005b6040513d5f823e3d90fd5b506108fc6068565b90630f01bd8760e21b5f5260045260245264ffffffffff421660445260645ffd5b5f80fdfea26469706673582212206ea0d2ba1e0cb26cc9293b24f1a7aecc1de7e328ca83d6b3bf5382ac44c7390064736f6c634300081a0033' as Hex

const SAFE_PROPOSAL_SUCCESS = {
  address: SAFE,
  topics: [toEventSelector('ExecutionSuccess(bytes32,uint256)'), HASH],
  data: `0x${'00'.repeat(32)}` as Hex,
}

/** The node this suite runs against: canonical block 1, every receipt bound to its transaction. */
let node: ReturnType<typeof modelNode>
const receiptsAre: ReturnType<typeof modelNode>['receiptsAre'] = make => node.receiptsAre(make)

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

beforeEach(() => {
  for (const scope of listRelayrPendingScopes()) clearRelayrPendingSession(scope)
  const storage = new Map<string, string>()
  vi.stubGlobal('window', { localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
    key: (index: number) => [...storage.keys()][index] ?? null,
    get length() { return storage.size },
  } })
  vi.stubGlobal('navigator', { locks: { request: async (_name: string, _options: unknown, run: (lock: object) => Promise<unknown>) => run({}) } })
  clearViewAs()
  mocks.account = ALICE
  mocks.chainId = 1
  mocks.paymentChain = 1
  mocks.connectorUid = 'wallet-a'
  mocks.getAccount.mockImplementation(() => ({
    address: mocks.account,
    chainId: mocks.chainId,
    connector: { uid: mocks.connectorUid },
  }))
  mocks.connectedWallet.mockImplementation(async (chainId: number) => {
    mocks.chainId = chainId
    mocks.wallet.chain = { id: chainId }
    return { wallet: mocks.wallet, account: ALICE }
  })
  mocks.requireReview.mockResolvedValue(undefined)
  mocks.chooseFunding.mockResolvedValue(1)
  mocks.readAuthorityIdentity.mockResolvedValue({ kind: 'eoa' })
  mocks.isSafeConnection.mockReturnValue(false)
  mocks.findPendingSafeAppProposal.mockResolvedValue(null)
  mocks.waitForSafeExecutionHash.mockResolvedValue(DESTINATION_HASH)
  mocks.readMatchingAuthorityIdentities.mockResolvedValue({
    source: { kind: 'eoa' },
    destination: { kind: 'eoa' },
    matches: true,
  })
  mocks.client.call.mockResolvedValue({ data: '0x' })
  mocks.client.request.mockImplementation(async ({ method, params }) => {
    if (method === 'eth_getCode') return PAYMENT_RUNTIME
    if (method === 'eth_call') return params?.[0]?.data?.startsWith('0x572b6c05') ? `0x${'0'.repeat(63)}1` : '0x'
    throw new Error(`Unexpected RPC method ${method}`)
  })
  mocks.client.readContract.mockImplementation(async input => {
    if (input.functionName === 'eip712Domain') {
      return ['0x0f', 'JBForwarder', '1', 1n, TARGET, '0x00', []]
    }
    if (input.functionName === 'nonces') return 4n
    if (input.functionName === 'verify') return true
    throw new Error(`Unexpected read ${input.functionName}`)
  })
  node = modelNode(mocks.client, { chainId: () => mocks.chainId, blockHash: HASH })
  // A Safe app's execution logs the Safe's ExecutionSuccess for its proposal.
  receiptsAre(hash => ({
    transactionHash: hash,
    status: 'success',
    logs: [SAFE_PROPOSAL_SUCCESS],
  }))
  mocks.wallet.signTypedData.mockResolvedValue(`0x${'11'.repeat(65)}`)
  mocks.wallet.sendTransaction.mockResolvedValue(HASH)
  let entries: { chain: number; target: Address; data: Hex; value: string }[] = []
  // A destination hash holds its signed call; any other hash, the transaction the wallet last sent.
  const transactionOf = (hash: Hex) => {
    const entry = entries[[DESTINATION_HASH, SECOND_DESTINATION_HASH].indexOf(hash)]
    if (entry) return { hash, to: entry.target, input: entry.data, value: BigInt(entry.value), chainId: entry.chain, blockHash: HASH, blockNumber: 1n, transactionIndex: 0 }
    const [sent] = mocks.wallet.sendTransaction.mock.calls.at(-1) ?? []
    return { hash, chainId: mocks.chainId, from: sent?.account, to: sent?.to, input: sent?.data, value: sent?.value, blockHash: HASH, blockNumber: 1n, transactionIndex: 0 }
  }
  mocks.client.getCode.mockResolvedValue(PAYMENT_RUNTIME)
  mocks.client.getTransaction.mockImplementation(async ({ hash }) => transactionOf(hash))
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const url = String(input)
    if (url.endsWith('/v1/bundle/prepaid') && init?.method === 'POST') {
      entries = JSON.parse(String(init.body)).transactions
      return response({
        bundle_uuid: BUNDLE_UUID,
        payment_info: [
          {
            chain: mocks.paymentChain,
            amount: '100',
            calldata: PAYMENT_CALLDATA,
            target: PAYMENT_ADDRESS,
            token: NATIVE_TOKEN,
            payment_deadline: PAYMENT_DEADLINE,
          },
        ],
        transactions: entries.map((request, index) => ({ tx_uuid: TX_UUIDS[index], request })),
        txn_uuids: TX_UUIDS,
      })
    }
    if (url.endsWith(`/v1/bundle/${BUNDLE_UUID}`)) {
      return response({
        bundle_uuid: BUNDLE_UUID,
        transactions: [
          { chain: 1, tx_uuid: TX_UUIDS[0], status: { state: 'success', data: { hash: DESTINATION_HASH } } },
          { chain: 10, tx_uuid: TX_UUIDS[1], status: { state: 'success', data: { hash: SECOND_DESTINATION_HASH } } },
        ],
      })
    }
    throw new Error(`Unexpected request: ${url}`)
  })
})

describe('an authority write held by its write hold', () => {
  const calls = () => [{ chainId: 11155111 as const, authority: ALICE, target: TARGET, data: '0x1234' as Hex }]
  beforeEach(() => {
    mocks.client.estimateGas.mockResolvedValue(21_000n)
    mocks.client.getBlockNumber.mockResolvedValue(100n)
    Object.assign(mocks.client, { getTransactionCount: vi.fn(async () => 3), getChainId: vi.fn(async () => 11155111) })
  })

  it('holds a direct write whose wallet reply was lost: the next run sends nothing and offers the exit, which allows exactly one more', async () => {
    mocks.wallet.sendTransaction.mockRejectedValueOnce(new Error('wallet transport disconnected'))
    await expect(runAuthorityCalls({ signal: flow, calls: calls() })).rejects.toThrow()
    await expect(runAuthorityCalls({ signal: flow, calls: calls() })).rejects.toThrow()
    expect(mocks.wallet.sendTransaction).toHaveBeenCalledOnce()
    const [shown] = await listedHeld(ALICE, 11155111, mocks.client)
    expect(shown.state).toMatchObject({ status: 'held-no-hash', exit: true })
    await expect(shown.hold.exit(shown.state, { checkedWallet: true }, mocks.client as never)).resolves.toMatchObject({ released: true })
    await runAuthorityCalls({ signal: flow, calls: calls() })
    expect(mocks.wallet.sendTransaction).toHaveBeenCalledTimes(2)
  })

  it('holds a Safe app write whose reply was lost, the same way', async () => {
    mocks.isSafeConnection.mockReturnValue(true)
    mocks.readAuthorityIdentity.mockResolvedValue({ kind: 'safe', owners: [ALICE], threshold: 1n })
    mocks.readMatchingAuthorityIdentities.mockResolvedValue({ source: { kind: 'safe' }, destination: { kind: 'safe' }, matches: true })
    mocks.wallet.sendTransaction.mockRejectedValueOnce(new Error('wallet transport disconnected'))
    const safeCalls = [{ chainId: 11155111 as const, authority: ALICE, target: TARGET, data: '0x1234' as Hex }]
    await expect(runAuthorityCalls({ signal: flow, calls: safeCalls })).rejects.toThrow()
    await expect(runAuthorityCalls({ signal: flow, calls: safeCalls })).rejects.toThrow()
    expect(mocks.wallet.sendTransaction).toHaveBeenCalledOnce()
    expect((await listedHeld(ALICE, 11155111, mocks.client))[0]?.state).toMatchObject({ exit: true })
  })
})

describe('relayed ruleset queue', () => {
  it("wallet-action:queue-rulesets-across-selected-mainnets queues each mainnet's rules on its own controller and project behind one Relayr payment", async () => {
    mocks.client.estimateGas.mockResolvedValue(300_000n)
    const configuration = buildRulesetConfiguration({
      mustStartAtOrAfter: 1_800_000_000,
      duration: 604_800,
      weight: 1_000n * 10n ** 18n,
      weightCutPercent: 25_000_000,
    })
    const calls = ([[1, CONTROLLER, 7n], [10, OTHER_CONTROLLER, 9n]] as const).map(
      ([chainId, controller, projectId]) => buildQueueRulesetsAuthorityCall({
        chainId, authority: ALICE, controller, projectId,
        rulesetConfigurations: [configuration], memo: '', label: 'Queue new rules',
      }),
    )

    const progress: AuthorityProgress[] = []
    const result = await runAuthorityCalls({ signal: flow, calls, onProgress: p => progress.push(p) })
    expect(progress.filter(p => p.relayrProgress?.event.phase === 'signing').map(p =>
      [p.index, p.relayrProgress?.callIndexes, p.relayrProgress?.event])).toEqual([
      [0, [0, 1], { phase: 'signing', current: 1, total: 2, chainId: 1 }],
      [1, [0, 1], { phase: 'signing', current: 2, total: 2, chainId: 10 }],
    ])

    expect(result.relayrGroups).toBe(1)
    // Each chain's signed request queues its own project's rules on its own controller.
    const signed = mocks.wallet.signTypedData.mock.calls.map(([{ domain, message }]) => ({
      chainId: domain.chainId,
      to: message.to,
      call: decodeFunctionData({ abi: calls[0].abi!, data: message.data }),
    }))
    expect(signed).toEqual([
      { chainId: 1, to: CONTROLLER, call: { functionName: 'queueRulesetsOf', args: [7n, [configuration], ''] } },
      { chainId: 10, to: OTHER_CONTROLLER, call: { functionName: 'queueRulesetsOf', args: [9n, [configuration], ''] } },
    ])
    // One review shows each queue as the exact call its signature lets run, and one payment funds both.
    expect(mocks.requireReview).toHaveBeenCalledTimes(1)
    const reviewed = (mocks.requireReview.mock.calls[0][0] as ReviewModel).calls
    expect(reviewed.map(call => [call.to, call.data])).toEqual(signed.map((_, index) => [calls[index].target, calls[index].data]))
    expect(mocks.wallet.sendTransaction).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ to: PAYMENT_ADDRESS, data: PAYMENT_CALLDATA }),
    )
  })
})

describe('Authority gas estimation reaches the signed Relayr request', () => {
  it.each([
    [1, 11155111],
    [1, 1],
  ] as const)('sends calls Relayr cannot take on chains %s and %s in order after one review, with no signature or payment', async (first, second) => {
    const result = await runAuthorityCalls({ signal: flow, calls: [
      { chainId: first, authority: ALICE, target: TARGET, data: '0x1234' },
      { chainId: second, authority: ALICE, target: TARGET, data: '0x5678' },
    ] })
    expect(mocks.requireReview).toHaveBeenCalledTimes(1)
    expect(mocks.wallet.sendTransaction.mock.calls.map(([tx]) => tx.data)).toEqual(['0x1234', '0x5678'])
    expect(result.directResultDetails?.map(detail => detail.chainId)).toEqual([first, second])
    expect(mocks.wallet.signTypedData).not.toHaveBeenCalled()
    expect(mocks.chooseFunding).not.toHaveBeenCalled()
  })

  it('sends an untrusted-forwarder batch in order from the wallet', async () => {
    mocks.client.request.mockResolvedValue('0x')
    await runAuthorityCalls({ signal: flow, calls: [
      { chainId: 1, authority: ALICE, target: TARGET, data: '0x1234' },
      { chainId: 10, authority: ALICE, target: TARGET, data: '0x5678' },
    ] })
    expect(mocks.wallet.signTypedData).not.toHaveBeenCalled()
    expect(mocks.wallet.sendTransaction.mock.calls.map(([tx]) => tx.data)).toEqual(['0x1234', '0x5678'])
  })

  describe('the journal of ordered direct calls', () => {
    const SET_X = '0xaabbccdd01' as const
    const SET_Y = '0xaabbccdd02' as const
    const pair = (data: Hex = SET_X, second: 1 | 10 = 1) => [
      { chainId: 1 as const, authority: ALICE, target: TARGET, data },
      { chainId: second, authority: ALICE, target: TARGET, data: `${data}ff` as Hex },
    ]
    const savedRun = (data: Hex, second: 1 | 10 = 1) => ({
      scope: orderedCallsScope(ALICE, pair(data, second)), account: ALICE,
      calls: pair(data, second).map(call => ({ chainId: call.chainId, to: call.target, data: call.data, value: 0n })),
    }) as never
    const LATER = `0x${'9a'.repeat(32)}` as Hex

    it('keys a run by account, chain, target and function, and gives a lone call no journal', async () => {
      const engine = await loadReviewEngine()
      const send = vi.spyOn(engine, 'sendReviewed')
      try {
        await runAuthorityCalls({ signal: flow, calls: pair() })
        expect(send.mock.calls[0][0]).toMatchObject({ scope: orderedCallsScope(ALICE, pair()) })
        expect(orderedCallsScope(ALICE, pair(SET_Y))).toBe(orderedCallsScope(ALICE, pair()))
        expect(orderedCallsScope(ALICE, pair(SET_X, 10))).not.toBe(orderedCallsScope(ALICE, pair()))
        expect(orderedCallsScope(TARGET, pair())).not.toBe(orderedCallsScope(ALICE, pair()))
        await runAuthorityCalls({ signal: flow, calls: [pair(SET_Y)[0]] })
        expect(send.mock.calls[1][0].scope).toBeUndefined()
      } finally { send.mockRestore() }
    })

    it('continues a saved run of the same calls through core, direct even where Relayr could take them now', async () => {
      const engine = await loadReviewEngine()
      const saved = savedRun(SET_X, 10)
      const find = vi.spyOn(engine, 'findReviewedSequence').mockReturnValue(saved)
      const resume = vi.spyOn(engine, 'resumeReviewed').mockResolvedValue({ status: 'done', hashes: [HASH, LATER], receipts: [] })
      const send = vi.spyOn(engine, 'sendReviewed')
      try {
        const result = await runAuthorityCalls({ signal: flow, calls: pair(SET_X, 10) })
        expect(resume).toHaveBeenCalledExactlyOnceWith(saved, expect.objectContaining({ title: 'Review transactions' }), expect.anything())
        expect(send).not.toHaveBeenCalled()
        expect(mocks.wallet.sendTransaction).not.toHaveBeenCalled()
        expect(mocks.wallet.signTypedData).not.toHaveBeenCalled()
        expect(result.directResultDetails).toEqual([{ chainId: 1, hash: HASH }, { chainId: 10, hash: LATER }])
      } finally { find.mockRestore(); resume.mockRestore(); send.mockRestore() }
    })

    it('replaces a saved run of the same action with other arguments, and refuses while core will not drop it', async () => {
      const engine = await loadReviewEngine()
      const saved = savedRun(SET_X)
      const find = vi.spyOn(engine, 'findReviewedSequence').mockReturnValue(saved)
      const discard = vi.spyOn(engine, 'discardReviewedSequence').mockResolvedValue(undefined as never)
      const resume = vi.spyOn(engine, 'resumeReviewed')
      try {
        await runAuthorityCalls({ signal: flow, calls: pair(SET_Y) })
        expect(discard).toHaveBeenCalledExactlyOnceWith(saved)
        expect(resume).not.toHaveBeenCalled()
        expect(mocks.wallet.sendTransaction.mock.calls.map(([tx]) => tx.data)).toEqual([SET_Y, `${SET_Y}ff`])

        mocks.wallet.sendTransaction.mockClear()
        discard.mockRejectedValue(new Error('A step of this action is still pending.'))
        await expect(runAuthorityCalls({ signal: flow, calls: pair(SET_Y) })).rejects.toThrow('A step of this action is still pending.')
        expect(mocks.wallet.sendTransaction).not.toHaveBeenCalled()
      } finally { find.mockRestore(); discard.mockRestore(); resume.mockRestore() }
    })
  })

  it('preserves a single direct testnet call from the real authority', async () => {
    mocks.client.estimateGas.mockResolvedValue(21_000n)
    const result = await runAuthorityCalls({ signal: flow, calls: [
      { chainId: 11155111, authority: ALICE, target: TARGET, data: '0x1234' },
    ] })
    expect(result.directResults).toEqual([HASH])
    expect(result.directResultDetails).toEqual([{ chainId: 11155111, hash: HASH }])
    expect(mocks.wallet.signTypedData).not.toHaveBeenCalled()
    expect(mocks.wallet.sendTransaction).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ account: ALICE }))
  })

  it('retains the direct hash chain when another authority queues a Safe proposal', async () => {
    mocks.readAuthorityIdentity.mockImplementation(async (_client, authority) => authority === SAFE
      ? { kind: 'safe', threshold: 2, owners: [ALICE] }
      : { kind: 'eoa' })
    const safeResult = { chainId: 8453 as const, mode: 'service' as const, status: 'queued' as const, nonce: 0, safeTxHash: HASH }
    mocks.runSafeCalls.mockResolvedValueOnce([safeResult])
    const result = await runAuthorityCalls({ signal: flow, calls: [
      { chainId: 1, authority: ALICE, target: TARGET, data: '0x1234' },
      { chainId: 8453, authority: SAFE, target: TARGET, data: '0x5678' },
    ] })
    expect(result.directResults).toEqual([HASH])
    expect(result.directResultDetails).toEqual([{ chainId: 1, hash: HASH }])
    expect(result.safeResults).toEqual([safeResult])
    expect(mocks.wallet.sendTransaction).toHaveBeenCalledOnce()
    expect(mocks.wallet.signTypedData).not.toHaveBeenCalled()
  })

  it('keeps a prior Safe proposal queued while another authority signs on two chains', async () => {
    mocks.readAuthorityIdentity.mockImplementation(async (_client, authority) => authority === SAFE
      ? { kind: 'safe', threshold: 2, owners: [ALICE] } : { kind: 'eoa' })
    mocks.runSafeCalls.mockResolvedValueOnce([{ chainId: 8453, mode: 'service', status: 'queued', nonce: 0, safeTxHash: HASH }])
    const progress: AuthorityProgress[] = []
    await runAuthorityCalls({ signal: flow, onProgress: update => progress.push(update), calls: [
      { chainId: 8453, authority: SAFE, target: TARGET, data: '0x5678' },
      { chainId: 1, authority: ALICE, target: TARGET, data: '0x1234' },
      { chainId: 10, authority: ALICE, target: TARGET, data: '0x1234' },
    ] })
    expect(progress.findLast(update => update.relayrProgress?.event.phase === 'signing')).toMatchObject({
      index: 2, relayrProgress: { callIndexes: [1, 2], priorOutcomes: { 0: 'queued' }, event: { current: 2, chainId: 10 } },
    })
  })

  it('names the call being sent by its index, never while only checking', async () => {
    mocks.readAuthorityIdentity.mockImplementation(async (_client, authority) => authority === SAFE
      ? { kind: 'safe', threshold: 2, owners: [ALICE] }
      : { kind: 'eoa' })
    mocks.runSafeCalls.mockImplementationOnce(async ({ onProgress }) => {
      onProgress?.('Signing 1/1 Safe proposal…', 0)
      return [{ chainId: 8453, mode: 'service', status: 'queued', nonce: 0, safeTxHash: HASH }]
    })
    const progress: AuthorityProgress[] = []
    await runAuthorityCalls({ signal: flow, onProgress: update => progress.push(update), calls: [
      { chainId: 8453, authority: SAFE, target: TARGET, data: '0x5678' },
      { chainId: 1, authority: ALICE, target: TARGET, data: '0x1234' },
    ] })
    expect(progress.filter(update => update.kind === 'checking').every(update => update.index === undefined)).toBe(true)
    expect(progress.filter(update => update.kind !== 'checking').map(update => [update.kind, update.index, !!update.receiptPending]))
      .toEqual([['safe', 0, false], ['direct', 1, false], ['direct', 1, true], ['direct', 1, false]])
  })

  it('recovers a submitted bundle before callbacks inspect already changed project state', async () => {
    const reverifyAuthority = vi.fn().mockRejectedValue(new Error('Queue already changed'))
    const calls: AuthorityCall[] = [
      { chainId: 1, authority: ALICE, target: TARGET, data: '0x1234', reverifyAuthority },
      { chainId: 10, authority: ALICE, target: TARGET, data: '0x5678', reverifyAuthority },
    ]
    const scope = relayrCallsScope(calls)
    saveRelayrPendingSession(scope, { bundleUuid: BUNDLE_UUID, paymentHash: HASH,
      paymentChainId: 1, paymentStatus: 'submitted', chainIds: [1, 10], expectedCount: 2,
      records: [], itemCount: 2, account: ALICE, createdAt: Date.now() })
    try {
      await expect(runAuthorityCalls({ signal: flow, calls })).rejects.toThrow(/lacks exact destination proof/)
      expect(reverifyAuthority).not.toHaveBeenCalled()
      expect(mocks.wallet.signTypedData).not.toHaveBeenCalled()
    } finally { clearRelayrPendingSession(scope) }
  })

  it('rechecks the authority of a saved action whose payment reverted before paying it again', async () => {
    const calls: AuthorityCall[] = [
      { chainId: 1, authority: ALICE, target: TARGET, data: '0x1234' },
      { chainId: 10, authority: ALICE, target: TARGET, data: '0x5678' },
    ]
    const scope = relayrCallsScope(calls)
    saveRelayrPendingSession(scope, { bundleUuid: BUNDLE_UUID, paymentHash: HASH,
      paymentChainId: 1, paymentStatus: 'reverted', chainIds: [1, 10], expectedCount: 2,
      records: [], itemCount: 2, account: ALICE, createdAt: Date.now() })
    mocks.readAuthorityIdentity.mockResolvedValue({ kind: 'contract' })
    try {
      await expect(runAuthorityCalls({ signal: flow, calls })).rejects.toThrow(/unsupported contract/)
      expect(mocks.wallet.sendTransaction).not.toHaveBeenCalled()
    } finally { clearRelayrPendingSession(scope) }
  })

  it('rechecks an unpaid saved action after funding review before sending its payment', async () => {
    let changed = false
    const reverifyAuthority = vi.fn(async () => {
      if (changed) throw new Error('The original queue changed during review')
    })
    const calls: AuthorityCall[] = [
      { chainId: 1, authority: ALICE, target: TARGET, data: '0x1234', reverifyAuthority },
      { chainId: 10, authority: ALICE, target: TARGET, data: '0x5678', reverifyAuthority },
    ]
    const scope = relayrCallsScope(calls)
    mocks.client.estimateGas.mockResolvedValue(21_000n)
    // The payment is declined in the wallet, so the quote stays saved, unpaid.
    mocks.wallet.sendTransaction.mockRejectedValueOnce(Object.assign(new Error('User rejected the payment'), { code: 4001 }))
    try {
      await expect(runAuthorityCalls({ signal: flow, calls })).rejects.toThrow('User rejected the payment')
      mocks.wallet.sendTransaction.mockClear()
      mocks.requireReview.mockImplementation(async review => {
        if (review.title === 'Review execution payment') changed = true
      })
      await expect(runAuthorityCalls({ signal: flow, calls })).rejects.toThrow('The original queue changed during review')
      expect(mocks.wallet.signTypedData).toHaveBeenCalledTimes(2)
      expect(mocks.wallet.sendTransaction).not.toHaveBeenCalled()
    } finally { clearRelayrPendingSession(scope) }
  })

  it('classifies a saved session before its action\'s own recheck, so one whose requests ran ends with Discard', async () => {
    let ran = false
    const reverifyAuthority = vi.fn(async () => {
      if (ran) throw new Error('The authority, queue, or rules changed on Ethereum. Reload and review before sending.')
    })
    const calls: AuthorityCall[] = [
      { chainId: 1, authority: ALICE, target: TARGET, data: '0x1234', reverifyAuthority },
      { chainId: 10, authority: ALICE, target: TARGET, data: '0x5678', reverifyAuthority },
    ]
    const scope = relayrCallsScope(calls)
    mocks.client.estimateGas.mockResolvedValue(21_000n)
    // The payment is declined in the wallet, so the quote stays saved, unpaid.
    mocks.wallet.sendTransaction.mockRejectedValueOnce(Object.assign(new Error('User rejected the payment'), { code: 4001 }))
    try {
      await expect(runAuthorityCalls({ signal: flow, calls })).rejects.toThrow('User rejected the payment')
      mocks.wallet.sendTransaction.mockClear()
      // Anyone holding the signed requests ran them at the forwarder, so the queue changed.
      ran = true
      reverifyAuthority.mockClear()
      const read = mocks.client.readContract.getMockImplementation()!
      mocks.client.readContract.mockImplementation(async input => input.functionName === 'nonces' ? 5n
        : input.functionName === 'verify' ? false : read(input))
      mocks.client.getBlock.mockImplementation(async ({ blockTag }: { blockTag?: string } = {}) => blockTag === 'finalized'
        ? { number: 200n, hash: HASH, timestamp: BigInt(Math.floor(Date.now() / 1_000)) } : { hash: HASH })
      await expect(runAuthorityCalls({ signal: flow, calls })).rejects.toMatchObject({ name: 'RelayrDiscardError', scope, reason: 'ran' })
      expect(reverifyAuthority).not.toHaveBeenCalled()
      expect(mocks.wallet.signTypedData).toHaveBeenCalledTimes(2)
      expect(mocks.wallet.sendTransaction).not.toHaveBeenCalled()
    } finally { clearRelayrPendingSession(scope) }
  })

  it('routes a matching delegated EOA project-handle claim as a direct EOA call', async () => {
    const delegated = {
      kind: 'delegated-eoa' as const,
      delegation: TARGET,
    }
    mocks.readAuthorityIdentity.mockResolvedValue(delegated)
    mocks.readMatchingAuthorityIdentities.mockResolvedValue({
      source: { kind: 'eoa' },
      destination: delegated,
      matches: true,
    })

    const result = await runAuthorityCalls({
      signal: flow,
      calls: [
        {
          chainId: 1,
          detectionChainId: 10,
          authority: ALICE,
          target: TARGET,
          data: '0x1234',
        },
      ],
    })

    expect(result.directResults).toEqual([HASH])
    expect(mocks.wallet.sendTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ account: ALICE, to: TARGET, data: '0x1234' }),
    )
    expect(mocks.runSafeCalls).not.toHaveBeenCalled()
  })

  it('never treats a source-chain Safe as an EOA when its destination proxy is missing', async () => {
    mocks.readMatchingAuthorityIdentities.mockResolvedValue({
      source: {
        kind: 'safe',
        threshold: 2,
        owners: [ALICE],
        hasModules: false,
        modules: [],
      },
      destination: { kind: 'eoa' },
      matches: false,
    })

    await expect(
      runAuthorityCalls({
        signal: flow,
        calls: [
          {
            chainId: 1,
            detectionChainId: 10,
            authority: SAFE,
            target: TARGET,
            data: '0x1234',
          },
        ],
      }),
    ).rejects.toThrow(
      /Safe on Optimism.*not deployed on Ethereum.*Deploy same Safe on Ethereum.*project handle editor/,
    )
    expect(mocks.requireReview).not.toHaveBeenCalled()
    expect(mocks.client.request).not.toHaveBeenCalled()
  })

  it('rejects a source Safe whose mainnet address is a delegated EOA', async () => {
    mocks.readAuthorityIdentity.mockResolvedValue({
      kind: 'delegated-eoa',
      delegation: TARGET,
    })
    mocks.readMatchingAuthorityIdentities.mockResolvedValue({
      source: {
        kind: 'safe',
        threshold: 1,
        owners: [ALICE],
        hasModules: false,
        modules: [],
      },
      destination: { kind: 'delegated-eoa', delegation: TARGET },
      matches: false,
    })

    await expect(
      runAuthorityCalls({
        signal: flow,
        calls: [
          {
            chainId: 1,
            detectionChainId: 10,
            authority: SAFE,
            target: TARGET,
            data: '0x1234',
          },
        ],
      }),
    ).rejects.toThrow(/Safe on Optimism.*occupied by an EIP-7702 delegated EOA/i)
    expect(mocks.requireReview).not.toHaveBeenCalled()
    expect(mocks.wallet.sendTransaction).not.toHaveBeenCalled()
    expect(mocks.runSafeCalls).not.toHaveBeenCalled()
  })

  it('detects on the project chain but queues the Safe call on mainnet', async () => {
    mocks.readAuthorityIdentity.mockResolvedValue({
      kind: 'safe',
      threshold: 2,
      owners: [ALICE],
    })
    mocks.runSafeCalls.mockResolvedValue([])
    mocks.client.estimateGas.mockResolvedValue(21_000n)
    mocks.readMatchingAuthorityIdentities.mockResolvedValue({
      source: {
        kind: 'safe',
        threshold: 2,
        owners: [ALICE],
        hasModules: false,
        modules: [],
      },
      destination: {
        kind: 'safe',
        threshold: 2,
        owners: [ALICE],
        hasModules: false,
        modules: [],
      },
      matches: true,
    })

    await runAuthorityCalls({
      signal: flow,
      calls: [
        {
          chainId: 1,
          detectionChainId: 10,
          authority: SAFE,
          target: TARGET,
          data: '0x1234',
        },
      ],
    })

    // Safe dispatch is determined on the call chain; detectionChainId is
    // verified independently by the fail-closed identity parity read.
    expect(mocks.readAuthorityIdentity).toHaveBeenCalledWith(
      mocks.client,
      SAFE,
    )
    expect(mocks.runSafeCalls).toHaveBeenCalledWith(
      expect.objectContaining({
        signer: ALICE,
        calls: [
          expect.objectContaining({
            chainId: 1,
            safe: SAFE,
            target: TARGET,
            data: '0x1234',
          }),
        ],
      }),
    )
    expect(mocks.connectedWallet).not.toHaveBeenCalled()
  })

  it("refuses a Safe whose creation can't be proven on the call's chain, in one line", async () => {
    const safe = { kind: 'safe', threshold: 2, owners: [ALICE], hasModules: false, modules: [] }
    mocks.readAuthorityIdentity.mockResolvedValue(safe)
    mocks.readMatchingAuthorityIdentities.mockResolvedValue({
      source: safe,
      destination: safe,
      matches: false,
      creationUnproven: true,
    })

    await expect(
      runAuthorityCalls({
        signal: flow,
        calls: [{ chainId: 1, detectionChainId: 10, authority: SAFE, target: TARGET, data: '0x1234' }],
      }),
    ).rejects.toThrow("Can't verify this Safe is the same on Ethereum.")
    expect(mocks.readMatchingAuthorityIdentities).toHaveBeenCalledWith(
      expect.objectContaining({ sourceChainId: 10, authority: SAFE }),
    )
    expect(mocks.requireReview).not.toHaveBeenCalled()
    expect(mocks.runSafeCalls).not.toHaveBeenCalled()
  })

  it('rejects divergent cross-chain Safe control before review', async () => {
    mocks.readAuthorityIdentity.mockResolvedValue({
      kind: 'safe',
      threshold: 1,
      owners: [ALICE],
    })
    mocks.readMatchingAuthorityIdentities.mockResolvedValue({
      source: {
        kind: 'safe',
        threshold: 2,
        owners: [ALICE, TARGET],
        hasModules: false,
        modules: [],
      },
      destination: {
        kind: 'safe',
        threshold: 1,
        owners: [ALICE],
        hasModules: false,
        modules: [],
      },
      matches: false,
    })

    await expect(
      runAuthorityCalls({
        signal: flow,
        calls: [
          {
            chainId: 1,
            detectionChainId: 10,
            authority: SAFE,
            target: TARGET,
            data: '0x1234',
          },
        ],
      }),
    ).rejects.toThrow(/do not have the same current owners, threshold/)
    expect(mocks.requireReview).not.toHaveBeenCalled()
  })

  it('tracks a Safe app proposal through execution before returning success', async () => {
    mocks.account = SAFE
    mocks.isSafeConnection.mockReturnValue(true)
    mocks.readAuthorityIdentity.mockResolvedValue({
      kind: 'safe',
      threshold: 2,
      owners: [ALICE],
    })
    mocks.readMatchingAuthorityIdentities.mockResolvedValue({
      source: {
        kind: 'safe',
        threshold: 2,
        owners: [ALICE],
        hasModules: false,
        modules: [],
      },
      destination: {
        kind: 'safe',
        threshold: 2,
        owners: [ALICE],
        hasModules: false,
        modules: [],
      },
      matches: true,
    })
    mocks.connectedWallet.mockResolvedValueOnce({
      wallet: mocks.wallet,
      account: SAFE,
    })
    mocks.client.estimateGas.mockResolvedValue(21_000n)

    const result = await runAuthorityCalls({
      signal: flow,
      calls: [
        {
          chainId: 1,
          detectionChainId: 10,
          authority: SAFE,
          target: TARGET,
          data: '0x1234',
        },
      ],
    })

    expect(mocks.runSafeCalls).not.toHaveBeenCalled()
    expect(mocks.wallet.sendTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ account: SAFE, to: TARGET, data: '0x1234' }),
    )
    // The run's signal ends the wait for the Safe's execution.
    expect(mocks.waitForSafeExecutionHash).toHaveBeenCalledWith(
      1,
      HASH,
      { signal: flow },
    )
    expect(result.directResults).toEqual([DESTINATION_HASH])
    expect(result.directResultDetails).toEqual([{ chainId: 1, hash: DESTINATION_HASH }])
  })

  it("ends a Safe app proposal's wait with its flow, the proposal saved as submitted and nothing more sent", async () => {
    mocks.account = SAFE
    mocks.isSafeConnection.mockReturnValue(true)
    mocks.readAuthorityIdentity.mockResolvedValue({ kind: 'safe', threshold: 2, owners: [ALICE] })
    mocks.readMatchingAuthorityIdentities.mockResolvedValue({
      source: { kind: 'safe', threshold: 2, owners: [ALICE], hasModules: false, modules: [] },
      destination: { kind: 'safe', threshold: 2, owners: [ALICE], hasModules: false, modules: [] },
      matches: true,
    })
    mocks.connectedWallet.mockResolvedValue({ wallet: mocks.wallet, account: SAFE })
    mocks.client.estimateGas.mockResolvedValue(21_000n)
    const page = new AbortController()
    mocks.waitForSafeExecutionHash.mockImplementation((_chainId: number, _hash: Hex, { signal }: { signal: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new DOMException('Safe execution wait aborted', 'AbortError')), { once: true })
      }))
    const onSubmitted = vi.fn()

    const run = runAuthorityCalls({
      signal: page.signal,
      calls: [{ chainId: 1, detectionChainId: 10, authority: SAFE, target: TARGET, data: '0x1234', onSubmitted }],
    })
    await vi.waitFor(() => expect(mocks.waitForSafeExecutionHash).toHaveBeenCalledOnce())
    page.abort()

    await expect(run).rejects.toMatchObject({ name: 'AbortError' })
    // The proposal was saved as submitted before the wait, and nothing reads
    // or sends after it.
    expect(onSubmitted).toHaveBeenCalledExactlyOnceWith(HASH, 'safe-connector')
    expect(mocks.wallet.sendTransaction).toHaveBeenCalledOnce()
    expect(mocks.client.waitForTransactionReceipt).not.toHaveBeenCalled()
  })

  it('fails a Safe app proposal whose execution logged ExecutionFailure', async () => {
    mocks.account = SAFE
    mocks.isSafeConnection.mockReturnValue(true)
    mocks.readAuthorityIdentity.mockResolvedValue({
      kind: 'safe',
      threshold: 2,
      owners: [ALICE],
    })
    mocks.readMatchingAuthorityIdentities.mockResolvedValue({
      source: { kind: 'safe', threshold: 2, owners: [ALICE], hasModules: false, modules: [] },
      destination: { kind: 'safe', threshold: 2, owners: [ALICE], hasModules: false, modules: [] },
      matches: true,
    })
    mocks.connectedWallet.mockResolvedValueOnce({ wallet: mocks.wallet, account: SAFE })
    mocks.client.estimateGas.mockResolvedValue(21_000n)
    // A nonzero safeTxGas set in Safe makes a failed call log ExecutionFailure
    // (Safe 1.3 puts the safeTxHash in the data) inside a successful receipt.
    receiptsAre(hash => ({
      transactionHash: hash,
      status: 'success',
      logs: [
        {
          address: SAFE,
          topics: [toEventSelector('ExecutionFailure(bytes32,uint256)')],
          data: `${HASH}${'00'.repeat(32)}`,
        },
      ],
    }))

    await expect(
      runAuthorityCalls({
        signal: flow,
        calls: [
          {
            chainId: 1,
            detectionChainId: 10,
            authority: SAFE,
            target: TARGET,
            data: '0x1234',
            label: 'Set the terminal',
          },
        ],
      }),
    ).rejects.toThrow('Set the terminal reverted after Safe execution.')
  })

  it("does not report a Safe app proposal whose execution doesn't show it ran", async () => {
    mocks.account = SAFE
    mocks.isSafeConnection.mockReturnValue(true)
    mocks.readAuthorityIdentity.mockResolvedValue({ kind: 'safe', threshold: 2, owners: [ALICE] })
    mocks.connectedWallet.mockResolvedValueOnce({ wallet: mocks.wallet, account: SAFE })
    mocks.client.estimateGas.mockResolvedValue(21_000n)
    receiptsAre(hash => ({
      transactionHash: hash,
      status: 'success',
      logs: [],
    }))

    await expect(
      runAuthorityCalls({
        signal: flow,
        calls: [{ chainId: 1, authority: SAFE, target: TARGET, data: '0x1234', label: 'Set the terminal' }],
      }),
    ).rejects.toThrow(
      'Safe proposal submitted, but confirmation is unavailable. Check Safe before taking another action.',
    )
  })

  it.each([
    ['ran the reviewed call', '0x1234', true],
    ['ran another call', '0xdead', false],
  ] as const)('confirms a proposal Safe{Wallet} executed at once only when the execution %s', async (_, ran, confirmed) => {
    mocks.account = SAFE
    mocks.isSafeConnection.mockReturnValue(true)
    mocks.readAuthorityIdentity.mockResolvedValue({ kind: 'safe', threshold: 1, owners: [ALICE] })
    mocks.connectedWallet.mockResolvedValueOnce({ wallet: mocks.wallet, account: SAFE })
    mocks.client.estimateGas.mockResolvedValue(21_000n)
    // Safe{Wallet} executed at once and returned the execution's own hash; the
    // Safe's event names a safeTxHash this app never saw.
    mocks.waitForSafeExecutionHash.mockResolvedValue(HASH)
    receiptsAre(hash => ({
      transactionHash: hash,
      status: 'success',
      logs: [{ ...SAFE_PROPOSAL_SUCCESS, topics: [SAFE_PROPOSAL_SUCCESS.topics[0], `0x${'ef'.repeat(32)}`] }],
    }))
    mocks.client.getTransaction.mockImplementation(async ({ hash }) => ({
      hash,
      chainId: 1,
      blockHash: HASH,
      blockNumber: 1n,
      transactionIndex: 0,
      from: ALICE,
      to: SAFE,
      input: encodeFunctionData({
        abi: SAFE_EXEC_ABI,
        functionName: 'execTransaction',
        args: [TARGET, 0n, ran, 0, 0n, 0n, 0n, zeroAddress, zeroAddress, '0x'],
      }),
    }))

    const sent = runAuthorityCalls({
      signal: flow,
      calls: [{ chainId: 1, authority: SAFE, target: TARGET, data: '0x1234', label: 'Set the terminal' }],
    })

    if (confirmed) await expect(sent).resolves.toMatchObject({ directResults: [HASH] })
    else {
      await expect(sent).rejects.toThrow(
        'Safe proposal submitted, but confirmation is unavailable. Check Safe before taking another action.',
      )
    }
    expect(mocks.client.getTransaction).toHaveBeenCalledWith({ hash: HASH })
  })

  it('reuses an exact pending Safe app proposal without sending a duplicate', async () => {
    mocks.account = SAFE
    mocks.isSafeConnection.mockReturnValue(true)
    mocks.readAuthorityIdentity.mockResolvedValue({
      kind: 'safe',
      threshold: 2,
      owners: [ALICE],
    })
    const pending = {
      to: TARGET,
      value: '0',
      data: '0x1234' as Hex,
      operation: 0,
      safeTxGas: '0',
      baseGas: '0',
      gasPrice: '0',
      gasToken: '0x0000000000000000000000000000000000000000' as Address,
      refundReceiver: '0x0000000000000000000000000000000000000000' as Address,
      nonce: 7,
    }
    mocks.findPendingSafeAppProposal.mockResolvedValue({
      tx: pending, proposalHash: canonicalSafeTxHash(1, SAFE, pending),
      call: { to: TARGET, data: '0x1234', value: 0n },
    })

    const result = await runAuthorityCalls({
      signal: flow,
      calls: [
        {
          chainId: 1,
          authority: SAFE,
          target: TARGET,
          data: '0x1234',
        },
      ],
    })

    expect(mocks.findPendingSafeAppProposal).toHaveBeenCalledWith(
      mocks.client,
      1,
      SAFE,
      { to: TARGET, data: '0x1234', value: undefined },
      expect.objectContaining({ fetch: expect.any(Function) }),
    )
    expect(result.safeResults).toEqual([
      expect.objectContaining({
        status: 'queued',
        nonce: 7,
        safeTxHash: canonicalSafeTxHash(1, SAFE, pending),
      }),
    ])
    expect(mocks.wallet.sendTransaction).not.toHaveBeenCalled()
    expect(mocks.waitForSafeExecutionHash).not.toHaveBeenCalled()
  })

  it('rejects an owner-shaped spoof contract before Safe authorization', async () => {
    mocks.readAuthorityIdentity.mockResolvedValue({ kind: 'contract' })

    await expect(
      runAuthorityCalls({
        signal: flow,
        calls: [
          {
            chainId: 1,
            authority: SAFE,
            target: TARGET,
            data: '0x1234',
          },
        ],
      }),
    ).rejects.toThrow(/unsupported contract.*canonical Safe/i)

    expect(mocks.runSafeCalls).not.toHaveBeenCalled()
    expect(mocks.requireReview).not.toHaveBeenCalled()
    expect(mocks.wallet.sendTransaction).not.toHaveBeenCalled()
  })

  it('signs each ForwardRequest with the measured 2x estimate, not the 500k fallback', async () => {
    // A forwarded call that needs more than the 500k fallback: the OZ
    // forwarder caps the inner call at request.gas and reverts execute() when
    // the inner call runs out — AFTER the user paid Relayr for the bundle.
    mocks.client.estimateGas
      .mockResolvedValueOnce(800_000n) // chain 1 destination estimate
      .mockResolvedValueOnce(600_000n) // chain 10 destination estimate
      .mockResolvedValue(21_000n)

    const calls: AuthorityCall[] = [
      { chainId: 1, authority: ALICE, target: TARGET, data: '0x1234' },
      { chainId: 10, authority: ALICE, target: TARGET, data: '0x5678' },
    ]
    const result = await runAuthorityCalls({ signal: flow, calls })

    expect(result.relayrGroups).toBe(1)
    expect(mocks.client.request).toHaveBeenCalledWith({
      method: 'eth_call',
      params: [
        expect.objectContaining({
          from: ALICE,
          gas: '0x989680',
          to: TARGET,
        }),
        'latest',
      ],
    })
    expect(mocks.wallet.signTypedData).toHaveBeenCalledTimes(2)
    const signedGas = mocks.wallet.signTypedData.mock.calls.map(
      ([{ message }]) => message.gas,
    )
    expect(signedGas).toEqual([1_600_000n, 1_200_000n])
  })

  it('sends the measured gas, not the builder cap the wallet would reserve', async () => {
    // A wallet reserves gas * maxFeePerGas up front, so sending a 1M-gas
    // simulation cap demands ~0.003 ETH on Ethereum for a handle claim that
    // burns a fraction of it — funded accounts were rejected before signing.
    mocks.client.estimateGas.mockResolvedValue(120_000n)

    const calls: AuthorityCall[] = [
      {
        chainId: 1,
        authority: ALICE,
        target: TARGET,
        data: '0x1234',
        gas: 1_000_000n,
      },
    ]
    await runAuthorityCalls({ signal: flow, calls })

    expect(mocks.client.request).toHaveBeenCalledWith(
      expect.objectContaining({
        params: [expect.objectContaining({ gas: '0xf4240' }), 'latest'],
      }),
    )
    // Estimation stays bounded by the reviewed cap.
    expect(mocks.client.estimateGas).toHaveBeenCalledWith(
      expect.objectContaining({ gas: 1_000_000n }),
    )
    expect(mocks.wallet.sendTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ gas: 240_000n }),
    )
  })

  it('reviews the exact gas limit it sends', async () => {
    mocks.client.estimateGas.mockResolvedValue(120_000n)

    await runAuthorityCalls({
      signal: flow,
      calls: [{ chainId: 1, authority: ALICE, target: TARGET, data: '0x1234', gas: 1_000_000n }],
    })

    const reviewed = mocks.requireReview.mock.calls[0][0].calls
    expect(reviewed).toEqual([expect.objectContaining({ gas: 240_000n, safeTxGas: null })])
    expect(mocks.wallet.sendTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ gas: reviewed[0].gas }),
    )
  })

  it('proposes through a Safe app with safeTxGas 0 and reviews it', async () => {
    mocks.account = SAFE
    mocks.isSafeConnection.mockReturnValue(true)
    mocks.readAuthorityIdentity.mockResolvedValue({ kind: 'safe', threshold: 2, owners: [ALICE] })
    mocks.connectedWallet.mockResolvedValueOnce({ wallet: mocks.wallet, account: SAFE })
    mocks.client.estimateGas.mockResolvedValue(21_000n)

    await runAuthorityCalls({
      signal: flow,
      calls: [{ chainId: 1, authority: SAFE, target: TARGET, data: '0x1234' }],
    })

    const reviewed = mocks.requireReview.mock.calls[0][0].calls
    expect(reviewed).toEqual([expect.objectContaining({ safeTxGas: 0n, gas: null })])
    // The Safe app signs the sent gas as safeTxGas: 0 makes a failed call revert.
    expect(mocks.wallet.sendTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ gas: 0n }),
    )
  })

  it('preselects the funding chain the wallet started on before signing switched chains', async () => {
    mocks.client.estimateGas.mockResolvedValue(21_000n)
    let connectedChain = 8453
    mocks.getAccount.mockImplementation(() => ({ address: mocks.account, chainId: connectedChain }))
    mocks.connectedWallet.mockImplementation(async (chainId: number) => {
      connectedChain = chainId
      return { wallet: mocks.wallet, account: ALICE }
    })

    await runAuthorityCalls({ signal: flow, calls: [
      { chainId: 1, authority: ALICE, target: TARGET, data: '0x1234' },
      { chainId: 10, authority: ALICE, target: TARGET, data: '0x5678' },
    ] })

    expect(mocks.wallet.signTypedData).toHaveBeenCalledTimes(2)
    expect(connectedChain).not.toBe(8453)
    expect(mocks.chooseFunding).toHaveBeenCalledExactlyOnceWith(expect.any(Array), 8453)
  })

  it('never sends more than the builder cap', async () => {
    mocks.client.estimateGas.mockResolvedValue(900_000n)

    await runAuthorityCalls({
      signal: flow,
      calls: [
        {
          chainId: 1,
          authority: ALICE,
          target: TARGET,
          data: '0x1234',
          gas: 1_000_000n,
        },
      ],
    })

    expect(mocks.wallet.sendTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ gas: 1_000_000n }),
    )
  })

  it('keeps the builder cap when the node cannot estimate', async () => {
    mocks.client.estimateGas.mockRejectedValue(new Error('cannot estimate'))

    await runAuthorityCalls({
      signal: flow,
      calls: [
        {
          chainId: 1,
          authority: ALICE,
          target: TARGET,
          data: '0x1234',
          gas: 1_000_000n,
        },
      ],
    })

    expect(mocks.wallet.sendTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ gas: 1_000_000n }),
    )
  })

  it('falls back to 500k only when estimation itself fails', async () => {
    mocks.client.estimateGas
      .mockRejectedValueOnce(new Error('cannot estimate'))
      .mockRejectedValueOnce(new Error('cannot estimate'))
      .mockResolvedValue(21_000n)

    const calls: AuthorityCall[] = [
      { chainId: 1, authority: ALICE, target: TARGET, data: '0x1234' },
      { chainId: 10, authority: ALICE, target: TARGET, data: '0x5678' },
    ]
    await runAuthorityCalls({ signal: flow, calls })

    const signedGas = mocks.wallet.signTypedData.mock.calls.map(
      ([{ message }]) => message.gas,
    )
    expect(signedGas).toEqual([500_000n, 500_000n])
  })
})

describe('Authority calls a parent review already covered', () => {
  /** The parent's one review of `calls`, then a clean slate of reviews. */
  async function planOf(account: Address, calls: { chainId: number; to: Address; data: Hex }[]) {
    const plan = await (await loadReviewEngine()).reviewPlan({ account, calls }, reviewedSendDeps)
    mocks.requireReview.mockClear()
    return plan
  }
  it('sends a direct call without reviewing it again, at its measured gas', async () => {
    mocks.client.estimateGas.mockResolvedValue(120_000n)

    await runAuthorityCalls({
      signal: flow,
      calls: [{ chainId: 1, authority: ALICE, target: TARGET, data: '0x1234', gas: 1_000_000n }],
      plan: await planOf(ALICE, [{ chainId: 1, to: TARGET, data: '0x1234' }]),
    })

    expect(mocks.requireReview).not.toHaveBeenCalled()
    // The plan reviewed no gas: core measures it at send.
    expect(mocks.wallet.sendTransaction).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ to: TARGET, data: '0x1234', gas: undefined }),
    )
  })

  it('proposes a Safe app call without reviewing it again, at Safe gas 0', async () => {
    mocks.account = SAFE
    mocks.isSafeConnection.mockReturnValue(true)
    mocks.readAuthorityIdentity.mockResolvedValue({ kind: 'safe', threshold: 2, owners: [ALICE] })
    mocks.connectedWallet.mockResolvedValueOnce({ wallet: mocks.wallet, account: SAFE })
    mocks.client.estimateGas.mockResolvedValue(21_000n)

    await runAuthorityCalls({
      signal: flow,
      calls: [{ chainId: 1, authority: SAFE, target: TARGET, data: '0x1234' }],
      plan: await planOf(SAFE, [{ chainId: 1, to: TARGET, data: '0x1234' }]),
    })

    expect(mocks.requireReview).not.toHaveBeenCalled()
    expect(mocks.wallet.sendTransaction).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ account: SAFE, to: TARGET, data: '0x1234', gas: 0n }),
    )
  })

  it('reviews the relayed requests and their fee bound once more, and pays within it', async () => {
    mocks.client.estimateGas.mockResolvedValue(21_000n)

    await runAuthorityCalls({
      signal: flow,
      calls: [
        { chainId: 1, authority: ALICE, target: TARGET, data: '0x1234' },
        { chainId: 10, authority: ALICE, target: TARGET, data: '0x5678' },
      ],
      plan: await planOf(ALICE, [{ chainId: 1, to: TARGET, data: '0x1234' }, { chainId: 10, to: TARGET, data: '0x5678' }]),
    })

    expect(mocks.requireReview.mock.calls.map(([review]) => review.title)).toEqual(['Review relayed transactions'])
    expect(mocks.wallet.signTypedData).toHaveBeenCalledTimes(2)
  })
})

describe('One safety-check review per project batch', () => {
  const batchCall = (
    chainId: JBChainId,
    data: Hex,
    extra: Partial<ProjectBatchCall> = {},
  ): ProjectBatchCall => ({
    id: `${chainId}:${data}`, projectId: 7, chainId, authority: ALICE, target: TARGET,
    data, gas: 1_000_000n, relayr: false, ...extra,
  })
  const run = (calls?: ProjectBatchCall[], account: Address = ALICE) => runProjectBatch({
    signal: flow,
    scope: projectBatchScope('review-once', 1, 7), action: 'review-once', account, calls,
  })
  // Each receipt belongs to the exact call the wallet last sent.
  const receiptsProveSends = () => mocks.client.getTransaction.mockImplementation(async ({ hash }) => {
    const [sent] = mocks.wallet.sendTransaction.mock.calls.at(-1)!
    return { hash, chainId: 1, from: sent.account, to: sent.to, input: sent.data, value: sent.value, blockHash: HASH, blockNumber: 1n, transactionIndex: 0 }
  })

  beforeEach(() => {
    mocks.client.getBlockNumber.mockResolvedValue(1n)
    mocks.client.estimateGas.mockResolvedValue(120_000n)
  })

  it('sends every direct call after one review, each at its measured gas', async () => {
    receiptsProveSends()

    const batch = await run([batchCall(1, '0x1234'), batchCall(1, '0x5678')])

    expect(batch.status).toBe('complete')
    expect(mocks.requireReview).toHaveBeenCalledTimes(1)
    const [review] = mocks.requireReview.mock.calls[0]
    expect(review.calls.map((call: { data: Hex }) => call.data)).toEqual(['0x1234', '0x5678'])
    // A cap is not the gas limit sent: the plan binds none, and core measures each at send.
    for (const call of review.calls) expect(call).toMatchObject({ gas: null, safeTxGas: null })
    expect(mocks.wallet.sendTransaction.mock.calls.map(([tx]) => [tx.data, tx.gas])).toEqual([
      ['0x1234', undefined],
      ['0x5678', undefined],
    ])
  })

  it('reviews each send again when resuming a saved batch', async () => {
    receiptsProveSends()
    mocks.wallet.sendTransaction
      .mockResolvedValueOnce(HASH)
      .mockRejectedValueOnce(Object.assign(new Error('User rejected'), { code: 4001 }))
    await expect(run([batchCall(1, '0x1234'), batchCall(1, '0x5678')])).rejects.toThrow('User rejected')
    expect(mocks.requireReview).toHaveBeenCalledTimes(1)

    expect((await run()).status).toBe('complete')

    expect(mocks.requireReview).toHaveBeenCalledTimes(2)
    expect(mocks.requireReview.mock.calls[1][0]).toMatchObject({
      title: 'Review transaction',
      calls: [expect.objectContaining({ data: '0x5678', gas: 240_000n })],
    })
  })

  it('proposes every Safe app call after one review showing Safe gas 0', async () => {
    mocks.account = SAFE
    mocks.isSafeConnection.mockReturnValue(true)
    mocks.readAuthorityIdentity.mockResolvedValue({ kind: 'safe', threshold: 2, owners: [ALICE] })
    mocks.connectedWallet.mockResolvedValue({ wallet: mocks.wallet, account: SAFE })
    receiptsProveSends()

    const batch = await run([batchCall(1, '0x1234', { authority: SAFE })], SAFE)

    expect(batch.status).toBe('complete')
    expect(mocks.requireReview).toHaveBeenCalledTimes(1)
    const [review] = mocks.requireReview.mock.calls[0]
    expect(review.description).toMatch(/Choose the correct Safe nonce\.$/)
    expect(review.confirmLabel).toBe('Agree & continue to Safe')
    expect(review.calls).toEqual([
      expect.objectContaining({ from: SAFE, to: TARGET, data: '0x1234', gas: null }),
    ])
    expect(mocks.wallet.sendTransaction).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ account: SAFE, data: '0x1234', gas: 0n }),
    )
  })

  it('shows a relayed round in the batch review and pays it within that review', async () => {
    const batch = await run([
      batchCall(1, '0x1234', { relayr: undefined }),
      batchCall(10, '0x5678', { relayr: undefined }),
    ])

    expect(batch.status).toBe('complete')
    expect(mocks.requireReview).toHaveBeenCalledTimes(1)
    const [review] = mocks.requireReview.mock.calls[0]
    expect(review.title).toBe('Review project actions')
    expect(review.calls.map((call: { chainId: number; from: Address }) => [call.chainId, call.from])).toEqual([[1, ALICE], [10, ALICE]])
    expect(mocks.wallet.signTypedData.mock.calls.map(([{ message }]) => message.gas)).toEqual([1_000_000n, 1_000_000n])
    expect(mocks.wallet.sendTransaction.mock.calls.map(([tx]) => tx.chain.id)).toEqual([1])
  })

  it('pays a relayed round on the wallet\'s funding chain within the batch review', async () => {
    mocks.chainId = 8453
    mocks.paymentChain = 8453
    mocks.chooseFunding.mockResolvedValue(8453)
    const batch = await run([
      batchCall(1, '0x1234', { relayr: undefined }),
      batchCall(10, '0x5678', { relayr: undefined }),
    ])

    expect(batch.status).toBe('complete')
    expect(mocks.requireReview.mock.calls.map(([review]) => review.title)).toEqual(['Review project actions'])
    expect(mocks.chooseFunding).toHaveBeenCalledExactlyOnceWith(expect.any(Array), 8453)
    expect(mocks.wallet.sendTransaction.mock.calls.map(([tx]) => tx.chain.id)).toEqual([8453])
  })

  it('reviews the relayed requests and their payment when Relayr takes no payment on the wallet\'s chain', async () => {
    mocks.chainId = 137
    const batch = await run([
      batchCall(1, '0x1234', { relayr: undefined }),
      batchCall(10, '0x5678', { relayr: undefined }),
    ])

    expect(batch.status).toBe('complete')
    expect(mocks.requireReview.mock.calls.map(([review]) => review.title)).toEqual([
      'Review project actions',
      'Review relayed transactions',
      'Review execution payment',
    ])
  })

  it('reviews relayed calls a parent review never showed as its round', async () => {
    const { runRelayrCalls } = await import('@/lib/relayr')
    const plan = await (await loadReviewEngine()).reviewPlan({ account: ALICE, calls: [
      { chainId: 1, from: ALICE, to: TARGET, data: '0x1234', value: 0n, gas: 1_000_000n, relayrRound: 'other' },
      { chainId: 10, from: ALICE, to: TARGET, data: '0x9999', value: 0n, gas: 1_000_000n, relayrRound: 'other' },
    ] }, reviewedSendDeps)
    mocks.requireReview.mockClear()

    await runRelayrCalls({ account: ALICE, pendingScope: 'parent-mismatch', preferredPaymentChainId: 1, parent: { plan, round: 'other', chainId: 1 },
      calls: [
        { chainId: 1, target: TARGET, data: '0x1234', gas: 1_000_000n },
        { chainId: 10, target: TARGET, data: '0x5678', gas: 1_000_000n },
      ] })

    expect(mocks.requireReview.mock.calls.map(([review]) => review.title)).toEqual(['Review relayed transactions'])
  })
})


describe('authority final wallet context', () => {
  it('shows a direct step still confirming as pending and goes on to the next group', async () => {
    mocks.client.estimateGas.mockResolvedValue(21_000n)
    mocks.readAuthorityIdentity.mockImplementation(async (_client, authority) => authority === SAFE
      ? { kind: 'safe', threshold: 2, owners: [ALICE] }
      : { kind: 'eoa' })
    mocks.runSafeCalls.mockResolvedValueOnce([{ chainId: 8453, mode: 'service', status: 'queued', nonce: 0, safeTxHash: HASH }])
    const engine = await loadReviewEngine()
    const send = engine.sendReviewed
    const spy = vi.spyOn(engine, 'sendReviewed').mockImplementation(async (action, deps) => {
      action.follow?.onConfirming?.(0)
      return send(action, deps)
    })
    const onProgress = vi.fn()
    try {
      await runAuthorityCalls({ signal: flow, onProgress, calls: [
        { chainId: 11155111, authority: ALICE, target: TARGET, data: '0x1234' },
        { chainId: 8453, authority: SAFE, target: TARGET, data: '0x5678' },
      ] })
    } finally {
      spy.mockRestore()
    }
    expect(onProgress).toHaveBeenCalledWith({ kind: 'direct', receiptPending: true, message: engine.HELD_CONFIRMING_LINE, index: 0 })
    expect(mocks.wallet.sendTransaction.mock.calls.map(([tx]) => tx.data)).toEqual(['0x1234'])
    expect(mocks.runSafeCalls).toHaveBeenCalledOnce()
  })

  it('passes the selected chain explicitly and preserves ambiguous wallet failures', async () => {
    const onBeforeSubmissionAborted = vi.fn()
    mocks.wallet.sendTransaction.mockRejectedValueOnce(new Error('Wallet response lost'))
    await expect(runAuthorityCalls({ signal: flow, calls: [{ chainId: 10, authority: ALICE, target: TARGET, data: '0x1234', onBeforeSubmissionAborted }] })).rejects.toThrow('Wallet response lost')
    expect(mocks.wallet.sendTransaction).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ chain: { id: 10 }, account: ALICE }))
    expect(onBeforeSubmissionAborted).not.toHaveBeenCalled()
  })

  for (const viaSafe of [false, true]) {
    it.each(['account', 'chain', 'disconnected', 'view-as', 'route'] as const)(`refuses %s drift while ${viaSafe ? 'Safe' : 'direct'} persistence waits`, async drift => {
      const account = viaSafe ? SAFE : ALICE
      mocks.account = account
      mocks.isSafeConnection.mockReturnValue(viaSafe)
      if (viaSafe) mocks.readAuthorityIdentity.mockResolvedValue({ kind: 'safe', threshold: 2, owners: [ALICE] })
      mocks.connectedWallet.mockResolvedValue({ wallet: mocks.wallet, account })
      mocks.client.estimateGas.mockResolvedValue(21_000n)
      let release!: () => void
      const onSending = vi.fn(() => new Promise<void>(resolve => { release = resolve }))
      const onBeforeSubmissionAborted = vi.fn().mockResolvedValue(undefined)
      const run = runAuthorityCalls({ signal: flow, calls: [{ chainId: 1, authority: account, target: TARGET, data: '0x1234', onSending, onBeforeSubmissionAborted }] })
      const refused = expect(run).rejects.toThrow()
      await vi.waitFor(() => expect(onSending).toHaveBeenCalledOnce())
      if (drift === 'account') mocks.account = TARGET
      if (drift === 'chain') mocks.chainId = 10
      if (drift === 'disconnected') mocks.account = undefined
      if (drift === 'view-as') setViewAs(TARGET)
      if (drift === 'route') mocks.isSafeConnection.mockReturnValue(!viaSafe)
      release()
      try {
        await refused
        expect(mocks.wallet.sendTransaction).not.toHaveBeenCalled()
        expect(onBeforeSubmissionAborted).toHaveBeenCalledOnce()
      } finally { clearViewAs() }
    })
  }
})
