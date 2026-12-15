import { beforeEach, describe, expect, it, vi } from 'vitest'
import { encodeFunctionData, toEventSelector, zeroAddress, type Address, type Hex } from 'viem'
import {
  SAFE_EXEC_ABI,
  safeProposalFor,
  safeTransactionHash,
} from '@bananapus/nana-sdk-core/safe-service'

const mocks = vi.hoisted(() => ({
  account: '0x1111111111111111111111111111111111111111',
  walletChainId: undefined as number | undefined,
  safe: false,
  relayr: vi.fn(), rawRelayr: vi.fn(), authority: vi.fn(), identity: vi.fn(), review: vi.fn(), waitForExecution: vi.fn(),
  releaseRaw: vi.fn(), discard: vi.fn(), reportedExecution: vi.fn(), beforeLock: vi.fn(),
  client: { getTransaction: vi.fn(), getTransactionReceipt: vi.fn(), getBlock: vi.fn(),
    getBlockNumber: vi.fn(), getLogs: vi.fn() },
  pending: new Map<string, unknown>(),
  rawPending: new Map<string, unknown>(),
}))
vi.mock('@wagmi/core', () => ({ getAccount: () => ({ address: mocks.account, chainId: mocks.walletChainId }) }))
vi.mock('@/providers/Providers', () => ({ wagmiConfig: {} }))
vi.mock('@/lib/authority', () => ({ clientFor: () => mocks.client, runAuthorityCalls: mocks.authority }))
vi.mock('@bananapus/nana-sdk-core/safe', async importOriginal => ({
  ...(await importOriginal<typeof import('@bananapus/nana-sdk-core/safe')>()),
  readAuthorityIdentity: mocks.identity,
}))
vi.mock('@/lib/safe-connector', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/safe-connector')>()),
  isSafeConnection: () => mocks.safe,
  SAFE_NONCE_GUIDANCE: 'Choose the Safe nonce.',
  waitForSafeExecutionHash: mocks.waitForExecution,
  reportedSafeExecution: mocks.reportedExecution,
}))
vi.mock('@/lib/reviewed-send', () => ({ reviewedSendDeps: {} }))
/** The batch's one review is core's plan review; its plan stands in as a token. */
vi.mock('@/lib/preload-review', () => ({ loadReviewEngine: async () => ({ reviewPlan: mocks.review }) }))
vi.mock('@/lib/viewAs', () => ({ assertNoViewAs: () => {} }))
vi.mock('@/lib/relayr', () => ({
  hasRelayrPendingEvidence: (scope: string) => mocks.pending.has(scope) || window.localStorage.getItem(`jb-relayr-pending-v1:${scope}`) !== null,
  loadRelayrPendingSession: (scope: string) => mocks.pending.get(scope) ?? null,
  relayrForwardGas: () => 500_000n,
  discardRelayrSession: mocks.discard,
  relayrUnpaidUntil: (session: { paymentStatus?: string; until?: number }) => session.paymentStatus === 'unpaid' ? session.until ?? null : null,
  relayrTargetSupportsForwarder: async () => true,
  runRelayrCalls: mocks.relayr,
  withRelayrScopeLock: async (_scope: string, run: (locks: readonly never[]) => Promise<unknown>) => { mocks.beforeLock(_scope); return run([]) },
}))
vi.mock('@/lib/raw-relayr', () => ({
  isRawRelayrSessionReleased: mocks.releaseRaw,
  loadRawRelayrSession: (scope: string) => mocks.rawPending.get(scope) ?? null,
  runRawRelayrCalls: mocks.rawRelayr,
}))

import { RawQuoteNotObtainedError } from '@/lib/raw-relayr-lifecycle'
import { writeIntentKey } from '@bananapus/nana-sdk-core/review'
import { savedAttempts, writeHolds } from '@/lib/write-holds'
import { projectBatchFees, projectBatchRecoveryReason, recheckProjectBatch, isProjectBatchDraft, isReplaceableProjectBatch, loadProjectBatch, loadProjectBatches, projectBatchRounds, projectBatchScope, roundLabel, projectBatchStartOver, runProjectBatch, startOverProjectBatch,
  type ProjectBatch, type ProjectBatchCall } from '@/lib/project-batch'

/** A flow that never ends, for runs whose signal is not under test. */
const flow = new AbortController().signal

const ACCOUNT = mocks.account as Address
const TARGET = '0x2222222222222222222222222222222222222222' as Address
/** The plan core's review returns, as the batch hands it on. */
const PLAN = { account: ACCOUNT, calls: [], expiresAt: Number.MAX_SAFE_INTEGER }
const HASH = `0x${'ab'.repeat(32)}` as Hex
const BLOCK = `0x${'cd'.repeat(32)}` as Hex
const SUCCESS_TOPIC = toEventSelector('ExecutionSuccess(bytes32,uint256)')
/** The Safe's ExecutionSuccess for `safeTxHash`, in the transaction `transactionHash`. */
const executionSuccess = (safeTxHash: Hex, transactionHash: Hex) => ({
  address: ACCOUNT, topics: [SUCCESS_TOPIC, safeTxHash], data: `0x${'00'.repeat(32)}`, transactionHash,
})
/** The Safe's execTransaction of one call, as an owner sends it. */
const execTransaction = (data: Hex = '0x1234') => encodeFunctionData({
  abi: SAFE_EXEC_ABI, functionName: 'execTransaction',
  args: [TARGET, 3n, data, 0, 0n, 0n, 0n, zeroAddress, zeroAddress, '0x'],
})
/** The queued proposal of call() at `nonce`, with its real hash. */
const proposal = (nonce = 3, data: Hex = '0x1234') => {
  const tx = safeProposalFor({ to: TARGET, data, value: 3n }, nonce)
  return { ...tx, safeTxHash: safeTransactionHash(1, ACCOUNT, tx) }
}
const action = 'test-distribute'
const scope = projectBatchScope(action, 1, 7)
const call = (chainId = 1, suffix = ''): ProjectBatchCall => ({
  id: `${chainId}:${suffix}`, projectId: 7, chainId: chainId as 1, authority: ACCOUNT,
  target: TARGET, data: '0x1234', value: 3n, context: { amount: 6n, recipient: TARGET },
})
const run = (calls?: ProjectBatchCall[], extra = {}) => runProjectBatch({ signal: flow, scope, action, account: ACCOUNT, calls, reverify: async () => {}, ...extra })

beforeEach(() => {
  mocks.walletChainId = undefined
  vi.resetAllMocks()
  mocks.pending.clear()
  mocks.rawPending.clear()
  mocks.account = ACCOUNT
  mocks.safe = false
  mocks.review.mockResolvedValue(PLAN)
  const storage = new Map<string, string>()
  vi.stubGlobal('window', { localStorage: {
    get length() { return storage.size },
    key: (index: number) => [...storage.keys()][index] ?? null,
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  } })
  vi.stubGlobal('navigator', { locks: { request: async (_name: string, options: unknown, run?: (lock: object) => unknown) => (run ?? (options as (lock: object) => unknown))({}) } })
  mocks.identity.mockResolvedValue({ kind: 'eoa' })
  mocks.reportedExecution.mockResolvedValue(null)
  mocks.client.getBlock.mockImplementation(async ({ blockNumber }: { blockNumber?: bigint } = {}) => ({ hash: BLOCK, number: blockNumber ?? 10n, timestamp: 1n }))
  // The account reads the SDK's write hold takes.
  Object.assign(mocks.client, { getChainId: async () => 1, getTransactionCount: async () => 4 })
  mocks.client.getBlockNumber.mockResolvedValue(10n)
  mocks.client.getLogs.mockResolvedValue([])
  mocks.client.getTransaction.mockResolvedValue({ hash: HASH, chainId: 1, from: ACCOUNT,
    to: TARGET, input: '0x1234', value: 3n, blockHash: BLOCK, blockNumber: 10n, nonce: 3, transactionIndex: 0 })
  mocks.client.getTransactionReceipt.mockResolvedValue({ transactionHash: HASH,
    blockHash: BLOCK, blockNumber: 10n, status: 'success', logs: [], from: ACCOUNT, to: TARGET, transactionIndex: 0 })
  mocks.authority.mockImplementation(async ({ calls }: { calls: ProjectBatchCall[] }) => {
    await calls[0].reverifyAuthority?.()
    await calls[0].onSending?.('direct')
    await calls[0].onSubmitted?.(HASH, 'direct')
    return { directResults: [HASH], safeResults: [], relayrGroups: 0, relayrResults: [] }
  })
  mocks.relayr.mockImplementation(async options => {
    const saved = mocks.pending.get(options.pendingScope) as { paid?: boolean } | undefined
    if (!saved?.paid) await options.reverify()
    mocks.pending.set(options.pendingScope, { paid: true })
    // One bundle entry, and so one record, per chain.
    await options.onComplete([...new Set(options.calls.map((item: ProjectBatchCall) => item.chainId))].map(chain =>
      ({ chain, status: { state: 'success', data: { hash: HASH } } })))
    mocks.pending.delete(options.pendingScope)
  })
  mocks.rawRelayr.mockImplementation(async options => {
    if (!mocks.rawPending.has(options.pendingScope)) await options.reverify()
    mocks.rawPending.set(options.pendingScope, { paid: true })
    await options.onComplete(options.calls.map(() => ({ status: 'success', logs: [] })))
    mocks.rawPending.delete(options.pendingScope)
  })
})

describe('durable project batches', () => {
  it('requires live semantic validation for raw permissionless calls', async () => {
    await expect(run([{ ...call(), relayr: 'permissionless' }], { reverify: undefined })).rejects.toThrow('require live validation')
    expect(mocks.rawRelayr).not.toHaveBeenCalled()
  })

  it('discovers one immutable action journal through its original project aliases', async () => {
    const calls = [call(1, 'a'), call(10, 'a')]
    mocks.relayr.mockImplementation(async options => { mocks.pending.set(options.pendingScope, { paid: true }); throw new Error('original bundle pending') })
    await expect(run(calls)).rejects.toThrow('original bundle pending')
    const saved = loadProjectBatch(scope)!
    expect(loadProjectBatches(action)).toEqual([saved])
    expect(loadProjectBatches('unrelated-action')).toEqual([])
    expect(loadProjectBatch(projectBatchScope(action, 10, 7))?.id).toBe(saved.id)
  })

  it('reviews permissionless calls a Safe sends as the Safe, the sender that spends the plan', async () => {
    mocks.safe = true
    const calls = [call(1, 'a'), call(10, 'b')].map(item => ({ ...item, value: 0n, relayr: 'permissionless' as const }))
    // Only the review matters here; this harness can't prove a Safe's receipt.
    await run(calls).catch(() => {})
    expect(mocks.review).toHaveBeenCalledWith(expect.objectContaining({
      calls: calls.map(item => expect.objectContaining({ from: item.authority })),
    }), expect.anything())
    expect(mocks.rawRelayr).not.toHaveBeenCalled()
  })
  it('runs in a browser without Web Locks instead of refusing (R119)', async () => {
    vi.stubGlobal('navigator', {})
    expect((await run([call()])).status).toBe('complete')
  })
  it('finishes a recovered journal whose calls were already marked complete', async () => {
    const batch = await run([call()])
    const key = `jb-project-batch:v1:journal:${batch.id}`
    const saved = JSON.parse(window.localStorage.getItem(key)!)
    window.localStorage.setItem(key, JSON.stringify({ ...saved, status: 'pending' }))
    mocks.authority.mockClear()
    const recovered = await run()
    expect(recovered.status).toBe('complete')
    expect(loadProjectBatch(scope)).toBeNull()
    expect(mocks.authority).not.toHaveBeenCalled()
  })
  it('quotes independent same-chain and cross-chain payments in one raw Relayr bundle', async () => {
    const calls = [call(1, 'a'), call(1, 'b'), call(10, 'c')].map(item => ({ ...item, value: 0n, relayr: 'permissionless' as const }))
    const verify = vi.fn()
    const batch = await run(calls, { verifyCompletion: verify })
    expect(projectBatchRounds(calls)).toEqual([calls.map(item => item.id)])
    expect(batch.status).toBe('complete')
    expect(mocks.review).toHaveBeenCalledWith(expect.objectContaining({
      description: 'Pay network fees once for this batch. Each payment has its own result.',
      // Relayr's own account runs each permissionless call.
      calls: calls.map(() => expect.objectContaining({ from: 'relayr' })),
    }), expect.anything())
    expect(mocks.rawRelayr).toHaveBeenCalledTimes(1)
    expect(mocks.rawRelayr.mock.calls[0][0].calls).toEqual(calls)
    expect(verify.mock.calls.map(([item]) => item.id)).toEqual(calls.map(item => item.id))
    expect(mocks.relayr).not.toHaveBeenCalled()
    expect(mocks.authority).not.toHaveBeenCalled()
    expect(mocks.identity).not.toHaveBeenCalled()
  })

  it('maps signed requests to their reviewed calls and retains the fee and verified destination identities', async () => {
    const calls = [call(1, 'a'), call(10, 'b')]
    const onRelayrProgress = vi.fn()
    mocks.relayr.mockImplementationOnce(async options => {
      mocks.pending.set(options.pendingScope, { paymentStatus: 'submitted', paymentChainId: 8453, paymentHash: BLOCK })
      options.onProgress({ phase: 'signed', current: 1, total: 2, chainId: 1 })
      await options.onComplete(calls.map(item => ({ chain: item.chainId, status: { state: 'success', data: { hash: HASH } } })))
      mocks.pending.delete(options.pendingScope)
    })
    const onRelayPlanned = vi.fn()
    const batch = await run(calls, { onRelayrProgress, onRelayPlanned })
    expect(onRelayPlanned).toHaveBeenLastCalledWith(2)
    expect(onRelayrProgress).toHaveBeenCalledWith({ callIndexes: [0, 1], chainIds: [1, 10], event: { phase: 'signed', current: 1, total: 2, chainId: 1 } })
    expect(projectBatchFees(batch)).toEqual([{ round: 0, paymentStatus: 'submitted', paymentChainId: 8453, paymentHash: BLOCK }])
    expect(batch.relayrExecutions).toEqual(Object.fromEntries(calls.map(item => [item.id, HASH])))
  })

  it('shows a raw round in the batch review as one Relayr round paid on the wallet chain', async () => {
    mocks.walletChainId = 10
    const calls = [call(1, 'a'), call(10, 'c')].map(item => ({ ...item, value: 0n, relayr: 'permissionless' as const }))
    expect((await run(calls)).status).toBe('complete')
    const [review] = mocks.review.mock.calls[0]
    const round = review.calls[0].relayrRound
    expect(review.calls.map((item: { chainId: number; relayrRound?: string }) => [item.chainId, item.relayrRound])).toEqual([[1, round], [10, round]])
    expect(review.relayrRounds).toEqual({ [round]: { paymentChainId: 10 } })
    expect(mocks.rawRelayr.mock.calls[0][0].planned).toEqual({ plan: expect.anything(), round, chainId: 10 })
  })

  it('resumes the original raw payment bundle after completion proof fails', async () => {
    const calls = [call(1, 'a'), call(1, 'b')].map(item => ({ ...item, value: 0n, relayr: 'permissionless' as const }))
    const reverify = vi.fn()
    const verify = vi.fn().mockRejectedValueOnce(new Error('receipt unavailable'))
    await expect(run(calls, { reverify, verifyCompletion: verify })).rejects.toThrow('receipt unavailable')
    const saved = loadProjectBatch(scope)!
    expect(saved).not.toBeNull()
    expect(saved.completedIds).toEqual([])
    const rawScope = mocks.rawRelayr.mock.calls[0][0].pendingScope
    expect(mocks.rawPending.has(rawScope)).toBe(true)
    reverify.mockRejectedValue(new Error('already attempted'))
    const resumed = await run(undefined, { reverify, verifyCompletion: verify })
    expect(resumed.status).toBe('complete')
    expect(mocks.rawRelayr.mock.calls[1][0].pendingScope).toBe(rawScope)
    expect(mocks.authority).not.toHaveBeenCalled()
  })

  it('removes resolved unsent payments before quoting the remaining raw entries', async () => {
    const calls = [call(1, 'a'), call(1, 'b')].map(item => ({ ...item, value: 0n, relayr: 'permissionless' as const }))
    const batch = await run(calls, { reconcileUnsubmitted: async (item: ProjectBatchCall) => item.id === calls[0].id })
    expect(batch.status).toBe('complete')
    expect(mocks.rawRelayr.mock.calls[0][0].calls).toEqual([calls[1]])
  })

  it('retains a raw bundle when one entry has no exact proven receipt', async () => {
    const calls = [call(1, 'a'), call(1, 'b')].map(item => ({ ...item, value: 0n, relayr: 'permissionless' as const }))
    mocks.rawRelayr.mockImplementation(async options => {
      mocks.rawPending.set(options.pendingScope, { paid: true })
      await options.onComplete([{ status: 'success', logs: [] }])
    })
    await expect(run(calls)).rejects.toThrow('exact receipt')
    expect(loadProjectBatch(scope)?.completedIds).toEqual([])
  })

  it('keeps every allocation and relays repeated chain calls in order under one payment', async () => {
    // A wallet on a supported chain reviews the round's tags first: they keep each chain's calls together too.
    mocks.walletChainId = 1
    const calls = [call(1, 'a'), call(1, 'b'), call(10, 'a'), call(10, 'b')].map(item => ({ ...item, value: 0n }))
    expect(projectBatchRounds(calls)).toEqual([['1:a', '10:a'], ['1:b', '10:b']])
    const batch = await run(calls)
    expect(batch.status).toBe('complete')
    expect(batch.completedIds).toHaveLength(4)
    expect(mocks.relayr).toHaveBeenCalledTimes(1)
    expect(mocks.relayr.mock.calls[0][0].calls.map((item: ProjectBatchCall) => item.id)).toEqual(['1:a', '1:b', '10:a', '10:b'])
    expect(batch.relayrCallIds).toEqual({ 0: ['1:a', '1:b', '10:a', '10:b'] })
    expect(loadProjectBatch(scope)).toBeNull()
    expect(loadProjectBatch(projectBatchScope(action, 10, 7))).toBeNull()
    expect(batch.calls[0].context).toEqual(calls[0].context)
  })

  it('bundles any number of calls in one Relayr run', async () => {
    const calls = Array.from({ length: 20 }, (_item, index) => ({ ...call(1, String(index)), value: 0n }))
    const batch = await run([...calls, { ...call(10, 'a'), value: 0n }])
    expect(batch.status).toBe('complete')
    expect(mocks.relayr).toHaveBeenCalledOnce()
    expect(mocks.relayr.mock.calls[0][0].calls).toHaveLength(21)
    expect(batch.completedIds).toHaveLength(21)
  })

  it('keeps calls that carry value in separate rounds on their chain', async () => {
    const calls = [call(1, 'a'), call(1, 'b'), call(10, 'a')]
    const batch = await run(calls)
    expect(batch.status).toBe('complete')
    expect(mocks.relayr.mock.calls[0][0].calls.map((item: ProjectBatchCall) => item.id)).toEqual(['1:a', '10:a'])
    expect(batch.completedIds).toHaveLength(3)
  })

  it('relays fresh calls across all four Sepolia chains in one saved bundle', async () => {
    const chains = [11155111, 11155420, 84532, 421614]
    const completed = await run(chains.map(chain => call(chain)))
    expect(completed.status).toBe('complete')
    expect(completed.relayrChainIds).toEqual(chains)
    expect(mocks.relayr).toHaveBeenCalledTimes(1)
    expect(mocks.relayr.mock.calls[0][0].calls.map((item: ProjectBatchCall) => item.chainId)).toEqual(chains)
    expect(mocks.authority).not.toHaveBeenCalled()
  })

  it('keeps Relayr-opted-out cross-chain calls direct across durable rounds and receipt recovery', async () => {
    const calls = [call(1, 'a'), call(1, 'b'), call(10, 'a'), call(10, 'b')].map(item => ({ ...item, relayr: false as const }))
    mocks.client.getTransaction.mockImplementation(async () => {
      const submitted = mocks.authority.mock.calls.at(-1)![0].calls[0] as ProjectBatchCall
      return { hash: HASH, chainId: submitted.chainId, from: ACCOUNT, to: TARGET,
        input: submitted.data, value: 3n, blockHash: BLOCK }
    })
    mocks.client.getTransactionReceipt.mockRejectedValueOnce(new Error('receipt timeout'))
    await expect(run(calls)).rejects.toThrow('receipt timeout')
    expect(loadProjectBatch(scope)).toMatchObject({ rounds: [['1:a', '10:a'], ['1:b', '10:b']], completedIds: [] })
    expect(loadProjectBatch(scope)?.calls.every(item => item.relayr === false)).toBe(true)
    const completed = await run()
    expect(completed.status).toBe('complete')
    expect(completed.completedIds).toEqual(['1:a', '10:a', '1:b', '10:b'])
    expect(mocks.relayr).not.toHaveBeenCalled()
    expect(mocks.authority.mock.calls.map(([options]) => options.calls[0].id)).toEqual(['1:a', '10:a', '1:b', '10:b'])
    expect(loadProjectBatch(scope)).toBeNull()
    expect(loadProjectBatch(projectBatchScope(action, 10, 7))).toBeNull()
  })

  it('finishes an unsent later attempt that changed externally after the first receipt', async () => {
    const calls = [call(1, 'first'), call(1, 'changed')].map(item => ({ ...item, relayr: false as const }))
    let changedExternally = false
    const reconcileUnsubmitted = vi.fn(async (item: ProjectBatchCall) => item.id === '1:changed' && changedExternally)
    const verifyCompletion = vi.fn(async () => { changedExternally = true })
    const result = await run(calls, { reconcileUnsubmitted, verifyCompletion })
    expect(result.status).toBe('complete')
    expect(result.completedIds).toEqual(['1:first', '1:changed'])
    expect(mocks.authority).toHaveBeenCalledTimes(1)
    expect(verifyCompletion).toHaveBeenCalledTimes(1)
    expect(loadProjectBatch(scope)).toBeNull()
  })

  it('never reconciles an already submitted later attempt instead of verifying its original receipt', async () => {
    const calls = [call(1, 'first'), call(1, 'submitted')].map(item => ({ ...item, relayr: false as const }))
    mocks.client.getTransactionReceipt.mockResolvedValueOnce({ transactionHash: HASH,
      blockHash: BLOCK, blockNumber: 10n, status: 'success', logs: [] }).mockRejectedValueOnce(new Error('receipt timeout'))
    await expect(run(calls)).rejects.toThrow('receipt timeout')
    expect(loadProjectBatch(scope)?.completedIds).toEqual(['1:first'])
    expect(loadProjectBatch(scope)?.submissions['1:submitted'].hash).toBe(HASH)
    const reconcileUnsubmitted = vi.fn().mockResolvedValue(true)
    const verifyCompletion = vi.fn()
    const result = await run(undefined, { reconcileUnsubmitted, verifyCompletion })
    expect(result.status).toBe('complete')
    expect(reconcileUnsubmitted).not.toHaveBeenCalled()
    expect(verifyCompletion).toHaveBeenCalledTimes(1)
    expect(verifyCompletion.mock.calls[0][0].id).toBe('1:submitted')
    expect(mocks.authority).toHaveBeenCalledTimes(2)
  })

  it('never combines mainnet and testnet calls into the same paid round', async () => {
    mocks.client.getTransaction.mockImplementation(async () => {
      const submitted = mocks.authority.mock.calls.at(-1)![0].calls[0] as ProjectBatchCall
      return { hash: HASH, chainId: submitted.chainId, from: ACCOUNT, to: TARGET,
        input: submitted.data, value: 3n, blockHash: BLOCK }
    })
    const completed = await run([call(), call(11155111), call(10), call(84532)])
    expect(completed.status).toBe('complete')
    expect(mocks.relayr).toHaveBeenCalledTimes(1)
    expect(mocks.relayr.mock.calls[0][0].calls.map((item: ProjectBatchCall) => item.chainId)).toEqual([1, 10])
    expect(mocks.authority.mock.calls.map(([options]) => options.calls[0].chainId)).toEqual([11155111, 84532])
  })

  it('finishes an opted-in canonical reverted attempt without replaying it', async () => {
    const verifyCompletion = vi.fn()
    mocks.authority.mockImplementationOnce(async ({ calls }: { calls: ProjectBatchCall[] }) => {
      await calls[0].onSending?.('direct')
      await calls[0].onSubmitted?.(HASH, 'direct')
      throw new Error('Transaction reverted')
    })
    mocks.client.getTransactionReceipt.mockResolvedValueOnce({ transactionHash: HASH,
      blockHash: BLOCK, blockNumber: 10n, status: 'reverted', logs: [] })
    const result = await run([call(1, 'failed'), call(1, 'next')].map(item => ({ ...item, relayr: false as const })), { acceptRevertedTransactions: true, verifyCompletion })
    expect(result.status).toBe('complete')
    expect(verifyCompletion.mock.calls[0][1].status).toBe('reverted')
    expect(verifyCompletion.mock.calls[1][1].status).toBe('success')
    expect(mocks.authority).toHaveBeenCalledTimes(2)
    expect(loadProjectBatch(scope)).toBeNull()
  })

  it('recovers a saved canonical revert only when explicitly opted in', async () => {
    mocks.client.getTransactionReceipt.mockRejectedValueOnce(new Error('receipt timeout'))
    await expect(run([call()])).rejects.toThrow('receipt timeout')
    mocks.client.getTransactionReceipt.mockResolvedValue({ transactionHash: HASH,
      blockHash: BLOCK, blockNumber: 10n, status: 'reverted', logs: [] })
    await expect(run()).rejects.toThrow('not proven successful')
    const verifyCompletion = vi.fn()
    expect((await run(undefined, { acceptRevertedTransactions: true, verifyCompletion })).status).toBe('complete')
    expect(verifyCompletion.mock.calls[0][1].status).toBe('reverted')
    expect(mocks.authority).toHaveBeenCalledTimes(1)
  })

  it.each(['identity', 'canonical block', 'unknown receipt'])('keeps reverted recovery when %s is unproven', async failure => {
    mocks.client.getTransactionReceipt.mockRejectedValueOnce(new Error('receipt timeout'))
    await expect(run([call()])).rejects.toThrow('receipt timeout')
    mocks.client.getTransactionReceipt.mockResolvedValue({ transactionHash: HASH,
      blockHash: BLOCK, blockNumber: 10n, status: 'reverted', logs: [] })
    if (failure === 'identity') mocks.client.getTransaction.mockResolvedValue({ hash: HASH, chainId: 1, from: TARGET, to: TARGET, input: '0x1234', value: 3n, blockHash: BLOCK })
    if (failure === 'canonical block') mocks.client.getBlock.mockResolvedValue({ hash: HASH })
    if (failure === 'unknown receipt') mocks.client.getTransactionReceipt.mockRejectedValue(new Error('receipt timeout'))
    const verifyCompletion = vi.fn()
    await expect(run(undefined, { acceptRevertedTransactions: true, verifyCompletion })).rejects.toThrow()
    expect(verifyCompletion).not.toHaveBeenCalled()
    expect(loadProjectBatch(scope)?.status).toBe('pending')
    expect(mocks.authority).toHaveBeenCalledTimes(1)
  })

  it('preserves legacy direct testnet recovery after Relayr support is enabled', async () => {
    mocks.identity.mockResolvedValue({ kind: 'contract' })
    mocks.client.getTransaction.mockImplementation(async () => {
      const submitted = mocks.authority.mock.calls.at(-1)![0].calls[0] as ProjectBatchCall
      return { hash: HASH, chainId: submitted.chainId, from: ACCOUNT, to: TARGET,
        input: submitted.data, value: 3n, blockHash: BLOCK }
    })
    mocks.client.getTransactionReceipt.mockRejectedValueOnce(new Error('receipt timeout'))
    await expect(run([call(11155111), call(11155420), call(84532)])).rejects.toThrow('receipt timeout')
    const saved = loadProjectBatch(scope)!
    const key = `jb-project-batch:v1:journal:${saved.id}`
    const legacy = JSON.parse(window.localStorage.getItem(key)!)
    delete legacy.relayrChainIds
    window.localStorage.setItem(key, JSON.stringify(legacy))
    mocks.identity.mockResolvedValue({ kind: 'eoa' })
  mocks.reportedExecution.mockResolvedValue(null)

    const completed = await run()
    expect(completed.status).toBe('complete')
    expect(mocks.relayr).not.toHaveBeenCalled()
    expect(mocks.authority).toHaveBeenCalledTimes(3)
    expect(completed.completedIds).toHaveLength(3)
  })

  it('wallet-action:resume-a-reviewed-project-batch resumes an already paid round without rebuilding or revalidating stale source state', async () => {
    const defaultRelay = mocks.relayr.getMockImplementation()!
    mocks.relayr.mockImplementationOnce(async options => {
      mocks.pending.set(options.pendingScope, { paid: true })
      throw new Error('destination RPC timeout')
    })
    await expect(run([call(), call(10)])).rejects.toThrow('timeout')
    const reverify = vi.fn().mockRejectedValue(new Error('credits now zero'))
    mocks.relayr.mockImplementation(defaultRelay)
    const result = await run(undefined, { reverify })
    expect(result.status).toBe('complete')
    expect(reverify).not.toHaveBeenCalled()
  })

  it('abandons the saved journal once its round\'s Relayr session is discarded, so nothing sends those calls again without a fresh review (ruling R114 (f))', async () => {
    // The round's bundle may already have run: its session ends with Discard.
    mocks.relayr.mockImplementationOnce(async options => {
      mocks.pending.set(options.pendingScope, { discardable: 'ran' })
      throw new Error('This action\'s earlier signature may already have run. Check the project, then discard it to review it again.')
    })
    await expect(run([call(), call(10)])).rejects.toThrow('may already have run')
    expect(loadProjectBatch(scope)).toMatchObject({ status: 'pending', completedIds: [] })
    expect(loadProjectBatch(projectBatchScope(action, 10, 7))).not.toBeNull()
    // Discard removes the session.
    mocks.pending.clear()
    expect(loadProjectBatch(scope)).toBeNull()
    expect(loadProjectBatch(projectBatchScope(action, 10, 7))).toBeNull()
    await expect(run()).rejects.toThrow('Choose at least one project action.')
    expect(mocks.relayr).toHaveBeenCalledTimes(1)
    // A fresh review from live state starts its own journal.
    const fresh = await run([call(), call(10)])
    expect(fresh.status).toBe('complete')
    expect(mocks.relayr).toHaveBeenCalledTimes(2)
  })

  it('keeps the journal of a round whose signing stopped before anything was published', async () => {
    mocks.client.getTransaction.mockImplementation(async () => {
      const submitted = mocks.authority.mock.calls.at(-1)![0].calls[0] as ProjectBatchCall
      return { hash: HASH, chainId: submitted.chainId, from: ACCOUNT, to: TARGET, input: submitted.data, value: 3n, blockHash: BLOCK }
    })
    // The first round goes direct and completes; the second is relayed, and its signature is declined.
    const calls = [{ ...call(1, 'a'), relayr: false as const }, { ...call(10, 'a'), relayr: false as const }, call(1, 'b'), call(10, 'b')]
    mocks.relayr.mockImplementationOnce(async () => { throw new Error('Signature declined') })
    await expect(run(calls)).rejects.toThrow('Signature declined')
    expect(loadProjectBatch(scope)).toMatchObject({ status: 'pending', completedIds: ['1:a', '10:a'] })
    const resumed = await run()
    expect(resumed.status).toBe('complete')
    expect(mocks.relayr).toHaveBeenCalledTimes(2)
  })

  it('blocks another peer route from replacing a pending reviewed call set', async () => {
    mocks.relayr.mockImplementationOnce(async options => {
      mocks.pending.set(options.pendingScope, { paid: true })
      throw new Error('pending')
    })
    await expect(run([call(), call(10)])).rejects.toThrow('pending')
    await expect(runProjectBatch({ signal: flow, scope: projectBatchScope(action, 10, 7), action,
      account: ACCOUNT, calls: [call(10), { ...call(8453), data: '0xffff' }] })).rejects.toThrow('different reviewed settings')
    expect(mocks.relayr).toHaveBeenCalledTimes(1)
  })

  it('rejects a stale recovery review after another tab completed its journal', async () => {
    const completed = await run([call()])
    await expect(run([call()], { expectedBatchId: completed.id })).rejects.toThrow('completed or changed')
    expect(mocks.authority).toHaveBeenCalledTimes(1)
  })

  it('relays the eligible mainnet subset and stages a testnet call separately', async () => {
    const testnet = { ...call(11155111), data: '0xabcd' as Hex }
    mocks.client.getTransaction.mockResolvedValueOnce({ hash: HASH, chainId: 11155111,
      from: ACCOUNT, to: TARGET, input: '0xabcd', value: 3n, blockHash: BLOCK })
    const completed = await run([call(), testnet, call(10)])
    expect(completed.status).toBe('complete')
    expect(mocks.relayr.mock.calls[0][0].calls.map((item: ProjectBatchCall) => item.chainId)).toEqual([1, 10])
    expect(mocks.authority.mock.calls[0][0].calls[0].chainId).toBe(11155111)
    expect(completed.completedIds).toHaveLength(3)
  })

  it('journals a direct hash before a receipt timeout and never sends it twice', async () => {
    mocks.client.getTransactionReceipt.mockRejectedValueOnce(new Error('RPC unavailable'))
    await expect(run([call()])).rejects.toThrow('RPC unavailable')
    expect(loadProjectBatch(scope)?.submissions[call().id].hash).toBe(HASH)
    const onReceiptPending = vi.fn()
    expect((await run(undefined, { onReceiptPending })).status).toBe('complete')
    expect(onReceiptPending.mock.calls).toEqual([[true], [false]])
    expect(mocks.authority).toHaveBeenCalledTimes(1)
  })

  it.each(['direct', 'safe-connector'] as const)('releases only a proven pre-wallet %s marker so the reviewed action can retry', async kind => {
    mocks.authority.mockImplementationOnce(async ({ calls: [first] }) => {
      await first.onSending(kind)
      await first.onBeforeSubmissionAborted()
      throw new Error('Connected wallet changed before sending')
    })
    await expect(run([call()])).rejects.toThrow('changed before sending')
    expect(loadProjectBatch(scope)).toBeNull()
    expect((await run([call()])).status).toBe('complete')
    expect(mocks.authority).toHaveBeenCalledTimes(2)
  })

  it('never clears a saved hash when a stale pre-wallet cleanup arrives', async () => {
    mocks.authority.mockImplementationOnce(async ({ calls: [first] }) => {
      await first.onSending('direct')
      await first.onSubmitted(HASH, 'direct')
      await first.onBeforeSubmissionAborted()
      throw new Error('late cleanup')
    })
    await expect(run([call()])).rejects.toThrow('late cleanup')
    expect(loadProjectBatch(scope)?.submissions[call().id]).toMatchObject({ kind: 'direct', hash: HASH })
  })

  it('blocks unknown wallet submissions across reload instead of retrying them', async () => {
    mocks.authority.mockImplementationOnce(async ({ calls }) => {
      await calls[0].onSending('direct')
      throw new Error('transport lost after send')
    })
    await expect(run([call()])).rejects.toThrow('transport lost')
    // Nothing shows what became of it: the SDK's one check, never a resend and never a dead end.
    const shown = await run().catch(error => error)
    expect(shown).toMatchObject({ name: 'SavedAttemptShownError' })
    expect(mocks.authority).toHaveBeenCalledTimes(1)
    // Only the user's check retires the saved submission: then it is sent again, once.
    const outcome = await savedAttempts.recover(shown.attempt, mocks.client as never)
    expect(outcome.status).toBe('check')
    if (outcome.status !== 'check') return
    await expect(savedAttempts.retire(shown.attempt, { by: 'check', outcome })).resolves.toMatchObject({ retired: true })
    expect((await run()).status).toBe('complete')
    expect(mocks.authority).toHaveBeenCalledTimes(2)
  })

  it('follows a submission whose hash only its hold saved (a reload between them), never sending it again', async () => {
    mocks.authority.mockImplementationOnce(async ({ calls }) => {
      await calls[0].onSending('direct')
      // The SDK hold saved the wallet's hash; the page closed before the journal did.
      const batch = loadProjectBatch(scope)!
      const hold = writeHolds.open({ chainId: 1, account: ACCOUNT, safe: false,
        namespace: writeIntentKey('project-batch-call', { batch: batch.id, call: calls[0].id }), call: { to: TARGET, data: '0x1234', value: 3n } })
      await hold.send(mocks.client as never, async gate => { await gate.beforeSend(); gate.afterSubmit(HASH); return HASH })
      throw new Error('page closed')
    })
    await expect(run([call()])).rejects.toThrow('page closed')
    expect(loadProjectBatch(scope)!.submissions[call().id]).not.toHaveProperty('hash')
    expect((await run()).status).toBe('complete')
    expect(mocks.authority).toHaveBeenCalledTimes(1)
  })

  it("completes a hashless Safe{Wallet} submission once the SDK settled its execution, never saving the execution as a proposal", async () => {
    mocks.authority.mockImplementationOnce(async ({ calls }) => {
      await calls[0].onSending('safe-connector')
      throw new Error('Safe reply lost')
    })
    await expect(run([call()])).rejects.toThrow('Safe reply lost')
    // The hold settled the Safe's execution of the exact call: its hash is the execution, not a Safe proposal.
    const recover = vi.spyOn(savedAttempts, 'recover').mockResolvedValueOnce({ status: 'done', result: 'success', authenticated: false, hash: HASH } as never)
    const verify = vi.fn(async () => {})
    try {
      expect((await run(undefined, { verifyCompletion: verify })).status).toBe('complete')
    } finally {
      recover.mockRestore()
    }
    expect(verify).toHaveBeenCalledWith(expect.objectContaining({ id: call().id }), expect.anything())
    expect(mocks.client.getTransactionReceipt).toHaveBeenCalledWith({ hash: HASH })
    expect(mocks.authority).toHaveBeenCalledTimes(1)
  })

  it('allows another review after a definite wallet rejection with no exposed submission', async () => {
    mocks.authority.mockImplementationOnce(async ({ calls }) => {
      await calls[0].onSending('direct')
      throw Object.assign(new Error('User rejected'), { code: 4001 })
    })
    await expect(run([call()])).rejects.toThrow('User rejected')
    expect(loadProjectBatch(scope)).toBeNull()
    expect((await run([call()])).status).toBe('complete')
  })

  it('allows fresh inputs after a failed preflight before any wallet action', async () => {
    await expect(run([call()], { reverify: async () => { throw new Error('amount changed') } })).rejects.toThrow('amount changed')
    expect(loadProjectBatch(scope)).toBeNull()
    expect(mocks.authority).not.toHaveBeenCalled()
    expect((await run([call()])).status).toBe('complete')
  })

  it('durably clears a rejected later call while retaining an earlier completion', async () => {
    const send = mocks.authority.getMockImplementation()!
    mocks.authority.mockImplementationOnce(send).mockImplementationOnce(async ({ calls }) => {
      await calls[0].onSending('direct')
      throw Object.assign(new Error('User rejected'), { code: 4001 })
    })
    await expect(run([call(1, 'first'), call(1, 'second')].map(item => ({ ...item, relayr: false as const })))).rejects.toThrow('User rejected')
    const saved = loadProjectBatch(scope)!
    expect(saved.completedIds).toEqual(['1:first'])
    expect(saved.submissions['1:second']).toBeUndefined()
    expect((await run()).status).toBe('complete')
    expect(mocks.authority).toHaveBeenCalledTimes(3)
  })

  it('requires exact calldata, sender, and a canonical destination receipt', async () => {
    mocks.client.getTransaction.mockResolvedValueOnce({ hash: HASH, chainId: 1,
      from: ACCOUNT, to: TARGET, input: '0xffff', value: 3n, blockHash: BLOCK })
    await expect(run([call()])).rejects.toThrow('different project transaction')
    expect(loadProjectBatch(scope)?.completedIds).toEqual([])
    mocks.client.getBlock.mockResolvedValueOnce({ hash: HASH })
    await expect(run()).rejects.toThrow('no longer canonical')
    expect(mocks.authority).toHaveBeenCalledTimes(1)
  })

  it('wallet-action:distribute-payouts wallet-action:distribute-reserved-tokens keeps successful receipts pending when application events report a failed distribution', async () => {
    const verifyCompletion = vi.fn().mockRejectedValue(new Error('split hook failed'))
    await expect(run([call()], { verifyCompletion })).rejects.toThrow('split hook failed')
    await expect(run(undefined, { verifyCompletion })).rejects.toThrow('split hook failed')
    expect(mocks.authority).toHaveBeenCalledTimes(1)
    expect(loadProjectBatch(scope)?.completedIds).toEqual([])
  })

  it('persists application completion before clearing a paid Relayr recovery journal', async () => {
    const verifyCompletion = vi.fn().mockRejectedValue(new Error('distribution reverted'))
    await expect(run([call(), call(10)], { verifyCompletion })).rejects.toThrow('distribution reverted')
    expect(mocks.pending.size).toBe(1)
    expect(loadProjectBatch(scope)?.completedIds).toEqual([])
    verifyCompletion.mockResolvedValue(undefined)
    expect((await run(undefined, { verifyCompletion })).status).toBe('complete')
    expect(mocks.pending.size).toBe(0)
  })

  it('retains a Safe proposal and refuses to advance to a replacement nonce', async () => {
    const safeTx = proposal(3)
    mocks.authority.mockImplementation(async ({ calls }) => {
      await calls[0].onSafePrepared(safeTx)
      return { directResults: [], safeResults: [{ status: 'queued', safeTxHash: safeTx.safeTxHash }], relayrGroups: 0, relayrResults: [] }
    })
    const first = await run([call()])
    expect(first.status).toBe('pending')
    expect(first.completedIds).toEqual([])
    mocks.authority.mockImplementationOnce(async ({ calls }) => {
      await calls[0].onSafePrepared(proposal(4))
    })
    await expect(run()).rejects.toThrow('Safe nonce changed')
    expect(loadProjectBatch(scope)?.submissions[call().id].hash).toBe(safeTx.safeTxHash)
  })

  it('marks a proven obsolete Safe proposal without claiming execution or discarding its nonce/hash', async () => {
    const safeTx = proposal(3)
    mocks.authority.mockImplementationOnce(async ({ calls }) => {
      await calls[0].onSafePrepared(safeTx)
      return { directResults: [], safeResults: [{ status: 'queued', safeTxHash: safeTx.safeTxHash }], relayrGroups: 0, relayrResults: [] }
    })
    expect((await run([call()])).status).toBe('pending')
    const reconcileObsoleteSafe = vi.fn().mockResolvedValue(true)
    const verifyCompletion = vi.fn()
    const result = await run(undefined, { reconcileObsoleteSafe, verifyCompletion })
    expect(result.status).toBe('complete')
    expect(result.submissions['1:']).toMatchObject({
      hash: safeTx.safeTxHash,
      safeTx: { nonce: 3, safeTxHash: safeTx.safeTxHash },
    })
    expect(reconcileObsoleteSafe).toHaveBeenCalledTimes(1)
    expect(verifyCompletion).not.toHaveBeenCalled()
    expect(mocks.authority).toHaveBeenCalledTimes(1)
  })

  it.each(['still pending', 'different proposal', 'different hash'])('keeps a Safe proposal when %s', async condition => {
    const safeTx = proposal(3, condition === 'different proposal' ? '0xabcd' : '0x1234')
    mocks.authority.mockImplementationOnce(async ({ calls }) => {
      await calls[0].onSafePrepared(safeTx)
      return { directResults: [], safeResults: [{ status: 'queued', safeTxHash: safeTx.safeTxHash }], relayrGroups: 0, relayrResults: [] }
    })
    expect((await run([call()])).status).toBe('pending')
    if (condition === 'different hash') {
      const saved = loadProjectBatch(scope)!
      const key = `jb-project-batch:v1:journal:${saved.id}`
      const journal = JSON.parse(window.localStorage.getItem(key)!)
      journal.submissions['1:'].safeTx.safeTxHash = BLOCK
      window.localStorage.setItem(key, JSON.stringify(journal))
    }
    const reconcileObsoleteSafe = vi.fn().mockResolvedValue(condition !== 'still pending')
    // A saved proposal whose fields no longer hash to its hash is refused outright.
    await expect(run(undefined, { reconcileObsoleteSafe, reverify: vi.fn().mockRejectedValue(new Error('payment changed')) })).rejects.toThrow(
      condition === 'different hash' ? /does not match its fields/ : /payment changed/,
    )
    expect(loadProjectBatch(scope)?.status).toBe('pending')
    expect(reconcileObsoleteSafe).toHaveBeenCalledTimes(condition === 'still pending' ? 1 : 0)
    expect(mocks.authority).toHaveBeenCalledTimes(1)
  })

  /** A Safe app call whose wallet returned `returned`, then lost track of it before its receipt. */
  async function interruptedConnectorCall(returned: Hex) {
    mocks.authority.mockImplementationOnce(async ({ calls }) => {
      await calls[0].onSending('safe-connector')
      await calls[0].onSubmitted(returned, 'safe-connector')
      throw new Error('Safe service unavailable')
    })
    await expect(run([call()])).rejects.toThrow('Safe service unavailable')
    expect(loadProjectBatch(scope)?.submissions[call().id].fromBlock).toBe(10n)
  }
  /** The chain's view of the execution `hash`: an owner's execTransaction to the Safe. */
  function executedBy(hash: Hex, input: Hex, logs: unknown[], chainId = 1) {
    mocks.client.getTransaction.mockResolvedValue({ hash, chainId, from: TARGET, to: ACCOUNT,
      input, value: 0n, blockHash: BLOCK })
    mocks.client.getTransactionReceipt.mockResolvedValue({ transactionHash: hash,
      blockHash: BLOCK, blockNumber: 10n, status: 'success', logs })
  }
  const SAFE_TX = `0x${'ef'.repeat(32)}` as Hex
  const FAILED = 'The saved Safe proposal failed onchain. Review it again.'
  /** The Safe's ExecutionFailure for `safeTxHash`, in the transaction `transactionHash`. */
  const executionFailure = (safeTxHash: Hex, transactionHash: Hex) => ({
    ...executionSuccess(safeTxHash, transactionHash),
    topics: [toEventSelector('ExecutionFailure(bytes32,uint256)'), safeTxHash],
  })

  it('finds a connector execution from canonical Safe logs without a hosted service', async () => {
    // The Safe app returned its proposal's safeTxHash; an owner executed it later.
    await interruptedConnectorCall(SAFE_TX)
    const success = executionSuccess(SAFE_TX, HASH)
    mocks.client.getBlockNumber.mockResolvedValueOnce(11n)
    mocks.client.getLogs.mockResolvedValueOnce([success])
    executedBy(HASH, execTransaction(), [success])
    expect((await run()).status).toBe('complete')
    expect(mocks.client.getLogs).toHaveBeenCalledWith({ address: ACCOUNT, fromBlock: 10n, toBlock: 11n })
    expect(mocks.waitForExecution).not.toHaveBeenCalled()
    expect(mocks.authority).toHaveBeenCalledTimes(1)
  })

  it('scans for a later execution in windows the RPC accepts, and resumes a long scan where it stopped', async () => {
    await interruptedConnectorCall(SAFE_TX)
    // JB Center's RPC refuses an eth_getLogs range over 500 blocks.
    mocks.client.getLogs.mockImplementation(async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
      if (toBlock - fromBlock + 1n > 500n) throw new Error('Block range exceeds the 500 block limit (-32005)')
      return toBlock >= 60_000n && fromBlock <= 60_000n ? [executionSuccess(SAFE_TX, HASH)] : []
    })
    mocks.client.getBlockNumber.mockResolvedValue(60_100n)
    mocks.waitForExecution.mockRejectedValue(new DOMException('Safe execution wait aborted', 'AbortError'))
    executedBy(HASH, execTransaction(), [executionSuccess(SAFE_TX, HASH)])

    // One look scans at most 100 windows (50,000 blocks) from where the last stopped.
    expect((await run()).status).toBe('pending')
    expect(mocks.client.getLogs).toHaveBeenCalledTimes(100)
    expect(mocks.client.getLogs.mock.calls.every(([range]) => range.toBlock - range.fromBlock < 500n)).toBe(true)
    expect(loadProjectBatch(scope)?.submissions[call().id]).toMatchObject({ scannedTo: 50_009n })

    expect((await run()).status).toBe('complete')
    expect(mocks.client.getLogs.mock.calls[100][0]).toMatchObject({ fromBlock: 50_010n, toBlock: 50_509n })
    expect(mocks.authority).toHaveBeenCalledTimes(1)
  })

  /** A Safe proposal the queue holds, saved by a first run at block 10. */
  async function queuedProposal() {
    const safeTx = proposal(3)
    mocks.authority.mockImplementation(async ({ calls }) => {
      await calls[0].onSafePrepared(safeTx)
      return { directResults: [], safeResults: [{ status: 'queued', safeTxHash: safeTx.safeTxHash }], relayrGroups: 0, relayrResults: [] }
    })
    expect((await run([call()])).status).toBe('pending')
    return safeTx
  }

  it('records a scan only to 500 blocks behind the latest, so the next look reads the newest blocks again', async () => {
    await queuedProposal()
    mocks.client.getBlockNumber.mockResolvedValue(1_000n)
    const reconcileObsoleteSafe = vi.fn().mockResolvedValue(false)
    await run(undefined, { reconcileObsoleteSafe })
    expect(loadProjectBatch(scope)?.submissions[call().id]).toMatchObject({ fromBlock: 10n, scannedTo: 500n })
    mocks.client.getLogs.mockClear()
    await run(undefined, { reconcileObsoleteSafe })
    expect(mocks.client.getLogs.mock.calls[0][0]).toMatchObject({ fromBlock: 501n, toBlock: 1_000n })
  })

  it("keeps a saved proposal's scan when the queue offers the same proposal again", async () => {
    const safeTx = await queuedProposal()
    mocks.client.getBlockNumber.mockResolvedValue(2_010n)
    const reconcileObsoleteSafe = vi.fn().mockResolvedValue(false)
    expect((await run(undefined, { reconcileObsoleteSafe })).status).toBe('pending')
    expect(mocks.authority).toHaveBeenCalledTimes(2)
    expect(loadProjectBatch(scope)?.submissions[call().id]).toMatchObject({
      hash: safeTx.safeTxHash,
      fromBlock: 10n,
      scannedTo: 1_510n,
    })
    mocks.client.getLogs.mockClear()
    await run(undefined, { reconcileObsoleteSafe })
    expect(mocks.client.getLogs.mock.calls[0][0]).toMatchObject({ fromBlock: 1_511n })
  })

  it('stops a resume whose scan reached its bound before the obsolete and queue checks', async () => {
    await queuedProposal()
    mocks.client.getBlockNumber.mockResolvedValue(60_100n)
    const reconcileObsoleteSafe = vi.fn().mockResolvedValue(true)
    const onProgress = vi.fn()
    expect((await run(undefined, { reconcileObsoleteSafe, onProgress })).status).toBe('pending')
    expect(reconcileObsoleteSafe).not.toHaveBeenCalled()
    expect(mocks.authority).toHaveBeenCalledTimes(1)
    expect(onProgress).toHaveBeenLastCalledWith(expect.objectContaining({
      message: "This Safe proposal's history is still being read. Check this batch again to continue.",
    }))
    expect(loadProjectBatch(scope)?.submissions[call().id]).toMatchObject({ scannedTo: 50_009n })
  })

  it("looks for a saved Safe app proposal's execution with the flow's signal for 15 seconds at most, and a look that ends keeps it submitted", async () => {
    const page = new AbortController()
    await interruptedConnectorCall(SAFE_TX)
    expect(mocks.authority).toHaveBeenCalledWith(expect.objectContaining({ signal: flow }))
    mocks.waitForExecution.mockRejectedValue(new DOMException('Safe execution wait aborted', 'AbortError'))

    const resumed = await run(undefined, { signal: page.signal })
    expect(resumed.status).toBe('pending')
    expect(mocks.waitForExecution).toHaveBeenCalledWith(1, SAFE_TX, { signal: page.signal, lookMs: 15_000 })
    expect(loadProjectBatch(scope)?.submissions[call().id]).toMatchObject({ kind: 'safe-connector', hash: SAFE_TX })
    expect(mocks.authority).toHaveBeenCalledTimes(1)
  })

  it('recovers an execution Safe{Wallet} returned at once only when it ran the saved call', async () => {
    // Safe{Wallet} executed at once and returned the execution's own hash; the
    // Safe's ExecutionSuccess names its safeTxHash, which the app never saw.
    await interruptedConnectorCall(HASH)
    const success = executionSuccess(SAFE_TX, HASH)
    mocks.client.getLogs.mockResolvedValue([success])
    mocks.waitForExecution.mockResolvedValue(HASH)
    executedBy(HASH, execTransaction(), [success])
    expect((await run()).status).toBe('complete')
    expect(mocks.waitForExecution).toHaveBeenCalledWith(1, HASH, expect.anything())
    expect(mocks.authority).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['ran another call', () => executedBy(HASH, execTransaction('0xdead'), [executionSuccess(SAFE_TX, HASH)]),
      'Safe proposal submitted, but confirmation is unavailable. Check Safe before taking another action.'],
    ['cannot be read as an execution', () => executedBy(HASH, '0xdeadbeef', [executionSuccess(SAFE_TX, HASH)]),
      'Safe proposal submitted, but confirmation is unavailable. Check Safe before taking another action.'],
    ['reverted', () => {
      executedBy(HASH, execTransaction(), [])
      mocks.client.getTransactionReceipt.mockResolvedValue({ transactionHash: HASH,
        blockHash: BLOCK, blockNumber: 10n, status: 'reverted', logs: [] })
    }, 'Safe proposal submitted, but confirmation is unavailable. Check Safe before taking another action.'],
  ] as const)('retains a saved call whose execution %s across repeated recovery', async (_, executed, line) => {
    await interruptedConnectorCall(HASH)
    mocks.waitForExecution.mockResolvedValue(HASH)
    executed()
    await expect(run()).rejects.toThrow(line)
    const original = loadProjectBatch(scope)!
    expect(original.submissions[call().id]).toMatchObject({ kind: 'safe-connector', hash: HASH })
    await expect(run()).rejects.toThrow(line)
    expect(loadProjectBatch(scope)?.id).toBe(original.id)
    expect(loadProjectBatch(scope)?.submissions[call().id]).toMatchObject({ kind: 'safe-connector', hash: HASH })
    expect(mocks.authority).toHaveBeenCalledTimes(1)
  })

  it('releases an at-once saved call only after its authenticated inner failure', async () => {
    await interruptedConnectorCall(HASH)
    mocks.waitForExecution.mockResolvedValue(HASH)
    executedBy(HASH, execTransaction(), [executionFailure(SAFE_TX, HASH)])
    await expect(run()).rejects.toThrow(FAILED)
    expect(loadProjectBatch(scope)).toBeNull()
    mocks.client.getTransaction.mockResolvedValue({ hash: HASH, chainId: 1, from: ACCOUNT,
      to: TARGET, input: '0x1234', value: 3n, blockHash: BLOCK })
    mocks.client.getTransactionReceipt.mockResolvedValue({ transactionHash: HASH,
      blockHash: BLOCK, blockNumber: 10n, status: 'success', logs: [] })
    expect((await run([call()])).status).toBe('complete')
    expect(mocks.authority).toHaveBeenCalledTimes(2)
  })

  it('finds a proposal executed later whose call failed, and releases it', async () => {
    await interruptedConnectorCall(SAFE_TX)
    const failure = executionFailure(SAFE_TX, HASH)
    mocks.client.getBlockNumber.mockResolvedValueOnce(11n)
    mocks.client.getLogs.mockResolvedValueOnce([failure])
    // The service would report it failed; the chain already shows it.
    mocks.waitForExecution.mockRejectedValue(new DOMException('Safe execution wait aborted', 'AbortError'))
    executedBy(HASH, execTransaction(), [failure])
    await expect(run()).rejects.toThrow(FAILED)
    expect(loadProjectBatch(scope)).toBeNull()
  })

  it("releases a proposal Safe's service reports executed and failed, once its own receipt shows the failure", async () => {
    await interruptedConnectorCall(SAFE_TX)
    mocks.waitForExecution.mockRejectedValue(
      new Error('Safe executed the proposal, but the onchain transaction failed.'),
    )
    mocks.reportedExecution.mockResolvedValue(HASH)
    executedBy(HASH, execTransaction(), [executionFailure(SAFE_TX, HASH)])
    await expect(run()).rejects.toThrow(FAILED)
    expect(mocks.reportedExecution).toHaveBeenCalledWith(expect.any(Error), 1, ACCOUNT, SAFE_TX, expect.objectContaining({ fetch: expect.any(Function) }))
    expect(loadProjectBatch(scope)).toBeNull()
  })

  it.each([
    ['names no transaction', () => mocks.reportedExecution.mockResolvedValue(null)],
    ['cannot be read', () => mocks.reportedExecution.mockResolvedValue(null)],
    ['names a receipt that is not canonical', () => {
      mocks.reportedExecution.mockResolvedValue(HASH)
      executedBy(HASH, execTransaction(), [executionFailure(SAFE_TX, HASH)])
      mocks.client.getBlock.mockResolvedValue({ hash: `0x${'99'.repeat(32)}` })
    }],
  ] as const)("keeps a proposal the service reports failed while its record %s", async (_, setup) => {
    await interruptedConnectorCall(SAFE_TX)
    mocks.waitForExecution.mockRejectedValue(
      new Error('Safe executed the proposal, but the onchain transaction failed.'),
    )
    setup()
    await run().catch(() => undefined)
    expect(loadProjectBatch(scope)?.submissions[call().id]).toMatchObject({ kind: 'safe-connector', hash: SAFE_TX })
  })

  it('keeps a saved Safe call while the receipt that would release it is not canonical', async () => {
    await interruptedConnectorCall(HASH)
    mocks.waitForExecution.mockResolvedValue(HASH)
    executedBy(HASH, execTransaction('0xdead'), [executionSuccess(SAFE_TX, HASH)])
    mocks.client.getBlock.mockResolvedValue({ hash: `0x${'99'.repeat(32)}` })
    await expect(run()).rejects.toThrow('The original project receipt is no longer canonical. Check it again before continuing.')
    expect(loadProjectBatch(scope)?.submissions[call().id]).toMatchObject({ kind: 'safe-connector', hash: HASH })
  })

  it('keeps the rest of a batch when it releases one saved Safe call', async () => {
    const calls = [call(1, 'a'), call(10, 'b')].map(item => ({ ...item, relayr: false as const }))
    mocks.authority.mockImplementationOnce(async ({ calls: [first] }) => {
      await first.onSending('direct')
      await first.onSubmitted(HASH, 'direct')
      return { directResults: [HASH], safeResults: [], relayrGroups: 0, relayrResults: [] }
    }).mockImplementationOnce(async ({ calls: [second] }) => {
      await second.onSending('safe-connector')
      await second.onSubmitted(SAFE_TX, 'safe-connector')
      throw new Error('Safe service unavailable')
    })
    await expect(run(calls)).rejects.toThrow('Safe service unavailable')
    expect(loadProjectBatch(scope)?.completedIds).toEqual(['1:a'])

    // Only this call's authenticated inner failure releases its submission.
    mocks.waitForExecution.mockResolvedValue(SAFE_TX)
    executedBy(SAFE_TX, execTransaction(), [executionFailure(SAFE_TX, SAFE_TX)], 10)
    await expect(run()).rejects.toThrow(FAILED)
    expect(loadProjectBatch(scope)).toMatchObject({ status: 'pending', completedIds: ['1:a'] })
    expect(loadProjectBatch(scope)?.submissions['10:b']).toBeUndefined()
    expect(loadProjectBatch(scope)?.submissions['1:a']).toBeDefined()
  })

  it('lets the batch review cover each send, but reviews a resumed batch’s sends again', async () => {
    const send = mocks.authority.getMockImplementation()!
    mocks.authority.mockImplementationOnce(send).mockImplementationOnce(async ({ calls }) => {
      await calls[0].onSending('direct')
      throw Object.assign(new Error('User rejected'), { code: 4001 })
    })
    const calls = [call(1, 'first'), call(1, 'second')].map(item => ({ ...item, relayr: false as const, gas: 500_000n }))
    await expect(run(calls)).rejects.toThrow('User rejected')
    expect(mocks.review).toHaveBeenCalledTimes(1)
    // The builder's gas cap is not the gas limit the wallet is sent.
    expect(mocks.review.mock.calls[0][0].calls).toEqual(calls.map(() => expect.not.objectContaining({ gas: expect.anything() })))
    expect((await run()).status).toBe('complete')
    expect(mocks.review).toHaveBeenCalledTimes(1)
    expect(mocks.authority.mock.calls.map(([options]) => [options.calls[0].id, options.plan === PLAN]))
      .toEqual([['1:first', true], ['1:second', true], ['1:second', false]])
  })

  it('shows a Safe batch with Safe gas 0 and the Safe nonce guidance', async () => {
    mocks.safe = true
    expect((await run([call()], { title: 'Distribute' })).status).toBe('complete')
    expect(mocks.review).toHaveBeenCalledExactlyOnceWith({
      account: ACCOUNT,
      title: 'Distribute',
      description: 'Review each destination and its amounts. Later calls on the same chain wait for earlier calls to finish. Choose the Safe nonce.',
      confirmLabel: 'Agree & continue to Safe',
      calls: [expect.objectContaining({ chainId: 1, from: ACCOUNT, to: TARGET, data: '0x1234', value: 3n })],
    }, expect.anything())
    expect(mocks.authority.mock.calls[0][0].plan).toBe(PLAN)
  })

  it('reviews a send again when the connection changed after the batch review', async () => {
    mocks.review.mockImplementationOnce(async () => { mocks.safe = true; return PLAN })
    await run([call()])
    expect(mocks.authority.mock.calls[0][0].plan).toBeUndefined()
  })

  it('fails before wallet review when durable storage is unavailable', async () => {
    vi.stubGlobal('navigator', { locks: { request: async (_name: string, options: unknown, run?: (lock: object) => unknown) => (run ?? (options as (lock: object) => unknown))({}) } })
    window.localStorage.setItem = () => { throw new Error('quota') }
    await expect(run([call()])).rejects.toThrow('recovery')
    expect(mocks.authority).not.toHaveBeenCalled()
    expect(mocks.review).not.toHaveBeenCalled()
  })
})


describe('untouched draft replacement', () => {
  function seed(overrides: Partial<ProjectBatch> = {}) {
    const draft: ProjectBatch = { version: 1, id: 'draft', scope, action, account: ACCOUNT,
      title: 'Draft', status: 'pending', calls: [call()], completedIds: [], rounds: [[call().id]],
      submissions: {}, relayrRounds: [], ...overrides }
    const encoded = JSON.stringify(draft, (_key, value) => typeof value === 'bigint' ? { $projectBatchBigInt: String(value) } : value)
    window.localStorage.setItem('jb-project-batch:v1:journal:draft', encoded)
    window.localStorage.setItem(`jb-project-batch:v1:alias:${scope}`, 'draft')
    return draft
  }
  it('releases only a raw quote proven expired and unfunded under the batch and raw locks', async () => {
    const draft = seed({ relayrRounds: [0], relayrCallIds: { '0': [call().id] } })
    mocks.rawPending.set('project-batch:draft:0', { phase: 'quoted' })
    mocks.releaseRaw.mockResolvedValue(true)
    expect(await recheckProjectBatch(scope, draft.id)).toBe(true)
    expect(loadProjectBatch(scope)).toBeNull()
    expect(mocks.beforeLock).toHaveBeenCalledWith('raw:project-batch:draft:0')
    expect(mocks.authority).not.toHaveBeenCalled()
    expect(mocks.rawRelayr).not.toHaveBeenCalled()
  })
  it('preserves an unproven quote and explains why zero handled still needs recovery', async () => {
    const draft = seed({ relayrRounds: [0] })
    mocks.rawPending.set('project-batch:draft:0', { phase: 'quoted' })
    mocks.releaseRaw.mockResolvedValue(false)
    expect(await recheckProjectBatch(scope, draft.id)).toBe(false)
    expect(projectBatchRecoveryReason(draft)).toContain('quote is saved')
    expect(loadProjectBatch(scope)?.id).toBe(draft.id)
  })
  it('never releases a wallet send without a hash', async () => {
    const draft = seed({ submissions: { [call().id]: { kind: 'direct' } } })
    expect(await recheckProjectBatch(scope, draft.id)).toBe(false)
    expect(projectBatchRecoveryReason(draft)).toContain('without a saved transaction hash')
    expect(mocks.releaseRaw).not.toHaveBeenCalled()
  })
  it('replaces an untouched subset and reviews every newly selected call', async () => {
    const draft = seed()
    expect(isProjectBatchDraft(draft)).toBe(true)
    // Pause after the new intent is stored and before any submission.
    mocks.review.mockRejectedValue(new Error('stop at review'))
    await expect(run([call(), call(1, 'second')], { replaceDraft: { scope, id: draft.id } })).rejects.toThrow('stop at review')
    expect(mocks.review.mock.calls[0][0].calls).toHaveLength(2)
    expect(JSON.parse(window.localStorage.getItem('jb-project-batch:v1:journal:draft')!).abandoned).toBe(true)
    expect(mocks.authority).not.toHaveBeenCalled()
  })
  it.each([
    { submissions: { [call().id]: { kind: 'direct' as const } } },
    { submissions: { [call().id]: { kind: 'safe' as const, hash: HASH } } },
    { completedIds: [call().id] },
    { relayrPublished: [0] },
  ])('preserves potentially exposed journals despite zero or few receipts: %j', async changes => {
    const draft = seed(changes)
    expect(isProjectBatchDraft(draft)).toBe(false)
    await expect(run([call(), call(1, 'second')], { replaceDraft: { scope, id: draft.id } })).rejects.toThrow('may already be underway')
    expect(JSON.parse(window.localStorage.getItem('jb-project-batch:v1:journal:draft')!).abandoned).toBeUndefined()
    expect(mocks.review).not.toHaveBeenCalled()
  })
  it('rechecks exposure after acquiring locks when another tab started submitting', async () => {
    const draft = seed()
    mocks.beforeLock.mockImplementationOnce(() => seed({ submissions: { [call().id]: { kind: 'direct' } } }))
    await expect(run([call(), call(1, 'second')], { replaceDraft: { scope, id: draft.id } })).rejects.toThrow('changed in another tab')
    expect(JSON.parse(window.localStorage.getItem('jb-project-batch:v1:journal:draft')!).submissions).toHaveProperty(call().id)
    expect(mocks.review).not.toHaveBeenCalled()
  })
  it('locks old source and new destination aliases before replacing a legacy draft', async () => {
    const draft = seed()
    mocks.review.mockRejectedValue(new Error('stop at review'))
    await expect(run([{ ...call(), projectId: 9 }], {
      scope: 'route-destination-payments:1:9', action: 'route-destination-payments',
      replaceDraft: { scope, id: draft.id },
    })).rejects.toThrow('stop at review')
    expect(mocks.beforeLock.mock.calls.map(([key]) => key)).toEqual([
      'project-batch:route-destination-payments:1:9',
      `project-batch:${scope}`,
    ])
  })
  it('does not treat a malformed retained forwarded session as an untouched draft', async () => {
    const draft = seed()
    window.localStorage.setItem('jb-relayr-pending-v1:project-batch:draft:0', '{invalid')
    expect(isProjectBatchDraft(draft)).toBe(false)
    await expect(run([call()], { replaceDraft: { scope, id: draft.id } })).rejects.toThrow('may already be underway')
  })
  it.each(['pending', 'rawPending'] as const)('preserves a saved %s session even without journal publication markers', async store => {
    const draft = seed()
    mocks[store].set('project-batch:draft:0', {})
    expect(isProjectBatchDraft(draft)).toBe(false)
    await expect(run([call()], { replaceDraft: { scope, id: draft.id } })).rejects.toThrow('may already be underway')
  })
})

describe('the round in a progress line', () => {
  it('drops a round the first bundle took whole, and counts one it left', () => {
    const calls = [1, 8453, 8453].map((chainId, index) => ({ id: `c${index}`, chainId }))
    const batch = { rounds: [['c0', 'c1'], ['c2']], completedIds: [] as string[] } as unknown as ProjectBatch
    expect(roundLabel(batch, 0, calls as ProjectBatchCall[], 'quoting')).toBe('Quoting…')
    expect(roundLabel(batch, 0, calls.slice(0, 2) as ProjectBatchCall[], 'quoting')).toBe('Round 1/2: quoting…')
    expect(roundLabel(batch, 1, calls.slice(2) as ProjectBatchCall[], 'signing')).toBe('Round 2/2: signing…')
  })
})

describe('starting a saved batch over', () => {
  const two = () => [call(1, 'a'), call(10, 'b')]
  const journal = (id: string) => JSON.parse(window.localStorage.getItem(`jb-project-batch:v1:journal:${id}`)!)
  /** A run whose wallet left `session` (or nothing) behind when it stopped. */
  async function stopped(session?: Record<string, unknown>) {
    mocks.relayr.mockImplementation(async options => {
      if (session) mocks.pending.set(options.pendingScope, session)
      throw new Error('User rejected the request.')
    })
    await expect(run(two())).rejects.toThrow('User rejected')
    return loadProjectBatch(scope)
  }

  it('leaves nothing saved when the first signature is declined, so edited calls are reviewed at once', async () => {
    expect(await stopped()).toBeNull()
    mocks.review.mockRejectedValueOnce(new Error('stop at review'))
    await expect(run([{ ...call(1, 'a'), data: '0x9999' }, call(10, 'b')])).rejects.toThrow('stop at review')
    expect(mocks.review).toHaveBeenCalledTimes(2)
  })

  it('drops a batch left behind by a page closed before its first signature', async () => {
    const left = { version: 1, id: 'left', scope, action, account: ACCOUNT, title: 'Left', status: 'pending',
      calls: [{ ...call(), value: undefined, context: undefined }], completedIds: [], rounds: [[call().id]], submissions: {},
      relayrRounds: [0], relayrCallIds: { 0: [call().id] } }
    window.localStorage.setItem('jb-project-batch:v1:journal:left', JSON.stringify(left))
    window.localStorage.setItem(`jb-project-batch:v1:alias:${scope}`, 'left')
    expect(projectBatchStartOver(loadProjectBatch(scope)!)).toBe('ready')
    await startOverProjectBatch(scope, 'left')
    expect(loadProjectBatch(scope)).toBeNull()
    expect(journal('left').abandoned).toBe(true)
    // A second click, or another tab, finds nothing to drop.
    await startOverProjectBatch(scope, 'left')
  })

  it('waits for signatures that were never paid for to expire, then discards them with the batch', async () => {
    const until = Date.now() + 60_000
    const batch = (await stopped({ paymentStatus: 'unpaid', until }))!
    expect(projectBatchStartOver(batch)).toEqual({ until })
    await expect(startOverProjectBatch(scope, batch.id)).rejects.toThrow('may still go through')
    expect(mocks.discard).not.toHaveBeenCalled()
    mocks.pending.set(`project-batch:${batch.id}:0`, { paymentStatus: 'unpaid', until: 1 })
    mocks.discard.mockRejectedValueOnce(new Error('still expiring'))
    await expect(startOverProjectBatch(scope, batch.id)).rejects.toThrow('still expiring')
    expect(loadProjectBatch(scope)?.id).toBe(batch.id)
    mocks.discard.mockImplementation(async key => { mocks.pending.delete(key) })
    await startOverProjectBatch(scope, batch.id)
    expect(loadProjectBatch(scope)).toBeNull()
  })

  it.each(['sending', 'submitted', 'confirmed', 'reverted'])('never offers it while a payment is %s', async paymentStatus => {
    const batch = (await stopped({ paymentStatus }))!
    expect(projectBatchStartOver(batch)).toBeNull()
    await expect(startOverProjectBatch(scope, batch.id)).rejects.toThrow('may still go through')
    expect(loadProjectBatch(scope)?.id).toBe(batch.id)
  })

  it('keeps an unproven wallet send, and lets go of the rest once every sent call is proven', async () => {
    const batch = (await stopped({ paymentStatus: 'unpaid', until: 1 }))!
    mocks.pending.clear()
    const sent = { ...batch, relayrPublished: [], submissions: { [batch.calls[0].id]: { kind: 'direct' as const, hash: HASH } } }
    expect(projectBatchStartOver(sent)).toBeNull()
    expect(projectBatchStartOver({ ...sent, completedIds: [batch.calls[0].id] })).toBe('ready')
  })
})

describe('routing attempts that must not strand the user', () => {
  const routing = (suffix = 'a') => ({ ...call(1, suffix), value: 0n, relayr: 'permissionless' as const })
  function seed(overrides: Partial<ProjectBatch> = {}) {
    const draft: ProjectBatch = { version: 1, id: 'hashless', scope, action, account: ACCOUNT,
      title: 'Try again', status: 'pending', calls: [routing()], completedIds: [], rounds: [[routing().id]],
      submissions: {}, relayrRounds: [], ...overrides }
    const encoded = JSON.stringify(draft, (_key, value) => typeof value === 'bigint' ? { $projectBatchBigInt: String(value) } : value)
    window.localStorage.setItem('jb-project-batch:v1:journal:hashless', encoded)
    window.localStorage.setItem(`jb-project-batch:v1:alias:${scope}`, 'hashless')
    return draft
  }

  it('lets a fresh review replace routing payments whose wallet attempt returned no hash', async () => {
    const draft = seed({ submissions: { [routing().id]: { kind: 'direct' } } })
    expect(isProjectBatchDraft(draft)).toBe(false)
    expect(isReplaceableProjectBatch(draft)).toBe(true)
    mocks.review.mockRejectedValue(new Error('stop at review'))
    await expect(run([routing(), routing('b')], { replaceDraft: { scope, id: draft.id } })).rejects.toThrow('stop at review')
    expect(JSON.parse(window.localStorage.getItem('jb-project-batch:v1:journal:hashless')!).abandoned).toBe(true)
  })

  it.each([
    ['a hash was returned', { submissions: { [routing().id]: { kind: 'direct' as const, hash: HASH } } }],
    ['a Safe proposal exists', { submissions: { [routing().id]: { kind: 'safe' as const, hash: HASH } } }],
    ['a payment was handled', { submissions: { [routing().id]: { kind: 'direct' as const } }, completedIds: [routing().id] }],
    ['a paid bundle is saved', { submissions: { [routing().id]: { kind: 'direct' as const } }, relayrRounds: [0] }],
  ])('keeps holding when %s', async (_name, changes) => {
    const draft = seed(changes)
    if ('relayrRounds' in changes) mocks.pending.set('project-batch:hashless:0', { paymentStatus: 'submitted' })
    expect(isReplaceableProjectBatch(draft)).toBe(false)
    await expect(run([routing()], { replaceDraft: { scope, id: draft.id } })).rejects.toThrow('may already be underway')
  })

  it('keeps holding a hashless wallet attempt on calls that are not permissionless routing', () => {
    const draft = seed({ calls: [call()], rounds: [[call().id]], submissions: { [call().id]: { kind: 'direct' } } })
    expect(isReplaceableProjectBatch(draft)).toBe(false)
  })

  it('abandons the saved batch when the quote request ends with nothing reserved', async () => {
    mocks.rawRelayr.mockRejectedValue(new RawQuoteNotObtainedError('Cancelled. Nothing was paid.'))
    await expect(run([routing()])).rejects.toThrow('Nothing was paid')
    expect(loadProjectBatch(scope)).toBeNull()
  })

  it('hands the cancel signal to the quote and reports payment and attempt progress', async () => {
    const cancel = new AbortController()
    const beforePayment = vi.fn()
    const attempts = vi.fn()
    const onRelayrProgress = vi.fn()
    mocks.rawRelayr.mockImplementation(async options => {
      expect(options.signal).toBe(cancel.signal)
      await options.reverify()
      options.onQuoted()
      options.onRelayrProgress({ phase: 'choosing' })
      options.onAttempts(['checking', 'confirmed'])
      await options.onComplete(options.calls.map(() => ({ status: 'success', logs: [] })))
    })
    await run([routing('a'), routing('b')], { signal: cancel.signal, onRelayrProgress, onBeforePayment: beforePayment, onAttempts: attempts })
    expect(beforePayment).toHaveBeenCalledTimes(1)
    expect(onRelayrProgress).toHaveBeenCalledWith({ callIndexes: [], chainIds: [], event: { phase: 'choosing' } })
    expect(attempts).toHaveBeenCalledWith({ [routing('a').id]: 'checking', [routing('b').id]: 'confirmed' })
  })
})
