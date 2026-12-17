import { JBCoreContracts, NATIVE_TOKEN, USDC_ADDRESSES, jbV6ContractAddress, jbControllerAbi, type JBChainId } from '@bananapus/nana-sdk-core'
import { RESERVED_TOKEN_SPLIT_GROUP_ID, v6Address } from '@bananapus/nana-sdk-core/v6'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { type ReactNode } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, parseAbi, parseEther, zeroAddress, type Address } from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  wallet: { address: '0x1111111111111111111111111111111111111111', isConnected: true },
  clientFor: vi.fn(), runAuthorityCalls: vi.fn(), loadSession: vi.fn(), resume: vi.fn(), discard: vi.fn(),
  current: vi.fn(), upcoming: vi.fn(), contexts: vi.fn(), identity: vi.fn(),
  resolveSuckers: vi.fn(), receipt: vi.fn(),
}))
vi.mock('@bananapus/nana-sdk-core', async original => ({ ...await original<typeof import('@bananapus/nana-sdk-core')>(), resolveSuckers: mocks.resolveSuckers }))
vi.mock('@/hooks/useWallet', () => ({ useWallet: () => mocks.wallet }))
vi.mock('@/hooks/useViewedAccount', () => ({ useViewedAccount: () => mocks.wallet }))
vi.mock('wagmi', async original => ({
  ...await original<typeof import('wagmi')>(),
  usePublicClient: ({ chainId }: { chainId: number }) => mocks.clientFor(chainId),
  useReadContract: ({ chainId, functionName }: { chainId: JBChainId; functionName: string }) => ({ data: functionName === 'ownerOf' ? mocks.wallet.address : v6Address('JBController', chainId) }),
}))
vi.mock('@/components/ui/ModalShell', () => ({
  ModalShell: ({ children }: { children: ReactNode }) => children,
  useEnclosingModalCard: () => null,
  useHoldEnclosingModal: () => {},
}))
vi.mock('@/lib/authority', async original => ({ ...await original<typeof import('@/lib/authority')>(), clientFor: mocks.clientFor, runAuthorityCalls: mocks.runAuthorityCalls, safeOutcomeMessage: (_result: unknown, message: string) => message }))
vi.mock('@/lib/relayr', async original => ({ ...await original<typeof import('@/lib/relayr')>(), loadRelayrPendingSession: mocks.loadSession, resumeRelayrSession: mocks.resume, discardRelayrSession: mocks.discard }))
vi.mock('@bananapus/nana-sdk-core/safe', async importOriginal => ({
  ...(await importOriginal<typeof import('@bananapus/nana-sdk-core/safe')>()),
  readAuthorityIdentity: mocks.identity,
}))
vi.mock('@/lib/token-symbol', () => ({ tokenSymbol: async () => 'ETH' }))
vi.mock('@bananapus/nana-sdk-core/v6', async original => ({ ...await original<typeof import('@bananapus/nana-sdk-core/v6')>(), getCurrentRuleset: mocks.current, getUpcomingRuleset: mocks.upcoming, getAccountingContexts: mocks.contexts }))

import { assertQueueExecutionWindow, buildQueueDestinationConfig, newBaseFeedPairs, queueDestinationStages, queueStageStarts, queueSourceFingerprint, readQueueJournal, reviewedQueueCalls, rulesForQueueDestination, saveQueueJournal, submitQueueReview, verifyQueuedStageOrder, QueueRecovery, QueueRulesetFlow } from '@/components/project/QueueRulesetFlow'
import { clearSuckerGroups } from '@/lib/sucker-group'
import { relayrCallsScope } from '@/lib/relayr'
import { lapsingLocksForTests } from '@bananapus/nana-sdk-core/testing'

/** A flow that never ends, for runs whose signal is not under test. */
const flow = new AbortController().signal

type Rules = Parameters<typeof rulesForQueueDestination>[0]
type Source = Parameters<typeof buildQueueDestinationConfig>[2]
type Review = Parameters<typeof reviewedQueueCalls>[0]
const ACCOUNT = mocks.wallet.address as Address
const HOOK = '0x2222222222222222222222222222222222222222' as Address
const OTHER = '0x3333333333333333333333333333333333333333' as Address

function rules(patch: Partial<Rules> = {}): Rules {
  return { baseCurrency: 1, notice: 'custom', duration: 86400, weight: '100', weightCutPct: '1', reservedPct: '10', cashOutTaxPct: '5', pausePay: false, pauseCreditTransfers: false, pause721Transfers: false, holdFees: false, ownerMustSendPayouts: false, allowOwnerMinting: false, allowSetTerminals: true, allowSetController: true, allowTerminalMigration: true, allowSetCustomToken: true, allowAddAccountingContext: true, allowAddPriceFeed: true,
    limits: [{ token: NATIVE_TOKEN, symbol: 'ETH', decimals: 18, currency: 1, mode: 'limited', amount: '2', surplusAllowances: [{ amount: 3n, currency: 2 }] }], ...patch }
}
function source(chainId: JBChainId): Source {
  const ruleset = { id: 50, metadata: 0n, cycleNumber: 3, basedOnId: 40, start: 1_700_000_000, duration: 86400, weight: parseEther('100'), weightCutPercent: 10_000_000, approvalHook: zeroAddress } as Source['entry']['ruleset']
  const metadata = { reservedPercent: 1000, cashOutTaxRate: 500, baseCurrency: 1, pausePay: false, pauseCreditTransfers: false, allowOwnerMinting: false, allowSetCustomToken: true, allowTerminalMigration: true, allowSetTerminals: true, allowSetController: true, allowAddAccountingContext: true, allowAddPriceFeed: true, ownerMustSendPayouts: false, holdFees: false, scopeCashOutsToLocalBalances: true, useDataHookForPay: true, useDataHookForCashOut: true, dataHook: HOOK, metadata: 128 }
  const split = { percent: 100_000_000, projectId: 987n, beneficiary: OTHER, preferAddToBalance: true, lockedUntil: 2_000_000_000, hook: HOOK }
  return { action: 'current', option: { action: 'current', source: ruleset, mustStartAtOrAfter: 0, requiresStartDate: false }, entry: { ruleset, metadata }, rulesetId: 50n, terminal: v6Address('JBMultiTerminal', chainId), access: [{ ctx: { token: NATIVE_TOKEN, decimals: 18, currency: 1 }, symbol: 'ETH', payoutLimits: [{ amount: parseEther('2'), currency: 1 }], surplusAllowances: [{ amount: 3n, currency: 2 }] }], reservedSplits: [split], payoutSplits: [{ token: NATIVE_TOKEN, splits: [split] }] }
}
function review(chainIds: readonly JBChainId[] = [1, 8453]): Review {
  const destinations = chainIds.map((chainId, index) => {
    const src = source(chainId)
    const data = { current: src.entry, upcoming: null, latest: src.entry, latestApprovalStatus: 0, plan: { defaultAction: 'current' as const, options: [src.option], hasQueuedRuleset: false, hasMultipleQueuedRulesets: false }, sources: { current: src } }
    return { chainId, projectId: index ? 303 : 101, controller: v6Address('JBController', chainId), authority: ACCOUNT, source: src, data, configs: [buildQueueDestinationConfig(rules({ weight: '200' }), 2_000_000_000, src, chainId)], starts: [2_000_000_000], changes: [] }
  })
  return { account: ACCOUNT, configs: destinations[0].configs, destinations, clearsPayouts: false }
}
const storage = new Map<string, string>()
let currentReview: Review
const reads = new Map<number, ReturnType<typeof vi.fn>>()
function installReads() {
  for (const destination of currentReview.destinations) {
    const src = destination.source
    reads.set(destination.chainId, vi.fn(async request => {
      if (request.functionName === 'ownerOf') return ACCOUNT
      if (request.functionName === 'controllerOf') return destination.controller
      if (request.functionName === 'terminalsOf') return [src.terminal]
      if (request.functionName === 'latestQueuedRulesetOf') return [src.entry.ruleset, src.entry.metadata, 0]
      if (request.functionName === 'payoutLimitsOf') return src.access[0].payoutLimits
      if (request.functionName === 'surplusAllowancesOf') return src.access[0].surplusAllowances
      if (request.functionName === 'splitsOf') return request.args[2] === RESERVED_TOKEN_SPLIT_GROUP_ID ? src.reservedSplits : src.payoutSplits[0].splits
      throw new Error(`Unexpected read ${request.functionName}`)
    }))
  }
}
beforeEach(() => {
  clearSuckerGroups()
  mocks.resolveSuckers.mockReset().mockImplementation(async () => currentReview.destinations.map(item => ({ peerChainId: item.chainId, projectId: BigInt(item.projectId) })))
  storage.clear(); reads.clear(); currentReview = review(); mocks.wallet.address = ACCOUNT
  vi.stubGlobal('navigator', { locks: { request: async (_name: string, _options: unknown, run: (lock: object) => Promise<unknown>) => run({}) } })
  vi.stubGlobal('window', { localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) } })
  mocks.identity.mockResolvedValue({ kind: 'eoa' })
  mocks.loadSession.mockReturnValue({ paymentStatus: 'unpaid', createdAt: Date.now() })
  mocks.resume.mockResolvedValue({ records: [] })
  installReads()
  mocks.receipt.mockReset()
  mocks.clientFor.mockImplementation(chain => ({ readContract: reads.get(chain), getTransactionReceipt: mocks.receipt }))
  mocks.current.mockImplementation(async (_client, args) => currentReview.destinations.find(item => item.chainId === args.chainId)!.source.entry)
  mocks.upcoming.mockImplementation(mocks.current)
  mocks.contexts.mockImplementation(async (_client, args) => currentReview.destinations.find(item => item.chainId === args.chainId)!.source.access.map(item => item.ctx))
  mocks.runAuthorityCalls.mockImplementation(async ({ calls }) => { for (const call of calls) await call.reverifyAuthority?.(); return { directResults: [], relayrGroups: 1, relayrResults: [], safeResults: [] } })
})

describe('multichain ruleset configuration', () => {
  it('enables all testnet peers in the ruleset editor and disables a linked mainnet', async () => {
    currentReview = review([11155111, 11155420, 84532, 421614, 1])
    installReads()
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
    const home = currentReview.destinations[0]
    queryClient.setQueryData(['queueRulesetPrefill', home.chainId, home.projectId, home.controller], home.data)
    let renderer!: ReactTestRenderer
    await act(async () => { renderer = create(<QueryClientProvider client={queryClient}><QueueRulesetFlow chainId={home.chainId} projectId={home.projectId} isRevnet={false} chains={currentReview.destinations.map(item => [item.chainId, item.projectId])} /></QueryClientProvider>) })
    try {
      await act(async () => { renderer.root.findAllByType('button').find(button => button.children.includes('Edit rules'))!.props.onClick() })
      await act(async () => { await queryClient.refetchQueries({ queryKey: ['queueRulesetDestinations'] }) })
      const selection = renderer.root.findAllByType('fieldset').find(fieldset => fieldset.findAllByType('legend').some(legend => legend.children.includes('Queue on')))!
      const boxes = selection.findAllByType('button')
      expect(boxes.map(box => box.props.disabled)).toEqual([true, false, false, false, true])
      for (const box of boxes.slice(1, 4)) await act(async () => { box.props.onClick() })
      expect(selection.findAllByType('button').map(box => box.props['aria-pressed'])).toEqual([true, true, true, true, false])
    } finally {
      await act(async () => renderer.unmount())
      queryClient.clear()
    }
  })

  it('refuses a peer the onchain registry does not link before reading or queueing it', async () => {
    currentReview = review([11155111, 84532])
    installReads()
    mocks.resolveSuckers.mockResolvedValue([{ peerChainId: 11155111, projectId: 101n }])
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
    const home = currentReview.destinations[0]
    queryClient.setQueryData(['queueRulesetPrefill', home.chainId, home.projectId, home.controller], home.data)
    let renderer!: ReactTestRenderer
    await act(async () => { renderer = create(<QueryClientProvider client={queryClient}><QueueRulesetFlow chainId={home.chainId} projectId={home.projectId} isRevnet={false} chains={currentReview.destinations.map(item => [item.chainId, item.projectId])} /></QueryClientProvider>) })
    try {
      await act(async () => { renderer.root.findAllByType('button').find(button => button.children.includes('Edit rules'))!.props.onClick() })
      await act(async () => { await queryClient.refetchQueries({ queryKey: ['queueRulesetDestinations'] }) })
      const selection = renderer.root.findAllByType('fieldset').find(fieldset => fieldset.findAllByType('legend').some(legend => legend.children.includes('Queue on')))!
      await act(async () => { selection.findAllByType('button')[1].props.onClick() })
      await act(async () => { renderer.root.findAll(node => node.props.label === 'Reserved tokens' && typeof node.props.onChange === 'function')[0].props.onChange('12') })
      const reads = mocks.current.mock.calls.length
      await act(async () => { await renderer.root.findAllByType('button').find(button => button.children.includes('Queue new rules'))!.props.onClick() })
      expect(JSON.stringify(renderer.toJSON())).toContain("The Base Sepolia project listed here isn't linked onchain.")
      expect(mocks.current.mock.calls.length).toBe(reads)
      expect(mocks.runAuthorityCalls).not.toHaveBeenCalled()
    } finally {
      await act(async () => renderer.unmount())
      queryClient.clear()
    }
  })

  it('wallet-action:queue-rulesets-across-selected-mainnets revalidates one frozen ruleset call on each of the four testnets', async () => {
    currentReview = review([11155111, 11155420, 84532, 421614])
    installReads()
    const calls = reviewedQueueCalls(currentReview, 'current')
    for (const [index, call] of calls.entries()) {
      await expect(call.reverifyAuthority!()).resolves.toBeUndefined()
      const decoded = decodeFunctionData({ abi: jbControllerAbi, data: call.data })
      expect(decoded.args?.[0]).toBe(BigInt(currentReview.destinations[index].projectId))
    }
    expect(calls.map(call => call.chainId)).toEqual([11155111, 11155420, 84532, 421614])
  })

  it('rejects a mixed mainnet/testnet ruleset review before signing or funding', async () => {
    currentReview = review([1, 84532])
    installReads()
    await expect(reviewedQueueCalls(currentReview, 'current')[0].reverifyAuthority!()).rejects.toThrow(/all mainnets or all testnets/)
  })

  it('keeps a testnet Safe update separate after its authority changes', async () => {
    currentReview = review([11155111, 84532])
    installReads()
    mocks.identity.mockResolvedValue({ kind: 'safe', owners: [ACCOUNT] })
    await expect(reviewedQueueCalls(currentReview, 'current')[0].reverifyAuthority!()).rejects.toThrow(/Safe accounts.*separately|separately for Safe accounts/)
    const separate = { ...currentReview, destinations: [currentReview.destinations[0]] }
    await expect(reviewedQueueCalls(separate, 'current')[0].reverifyAuthority!()).resolves.toBeUndefined()
  })

  it('changes only reviewed scalar fields, preserving other chain settings and all source hooks/locked splits/allowances', () => {
    const baseline = rules()
    // The peer's own issuance currency (USD here) is one of the settings it keeps.
    const peer = rules({ duration: 172800, cashOutTaxPct: '25', holdFees: true, baseCurrency: 2 })
    const updated = rules({ weight: '250', reservedPct: '0' })
    const mapped = rulesForQueueDestination(baseline, updated, peer, 1, 8453)
    expect(mapped).toMatchObject({ duration: 172800, weight: '250', reservedPct: '0', cashOutTaxPct: '25', holdFees: true })
    const src = source(8453)
    src.entry.ruleset.approvalHook = OTHER
    src.entry.metadata.baseCurrency = 2
    const config = buildQueueDestinationConfig(mapped, 123, src, 8453)
    expect(config.metadata).toMatchObject({ baseCurrency: 2, dataHook: HOOK, metadata: 128, useDataHookForPay: true, useDataHookForCashOut: true, scopeCashOutsToLocalBalances: true, reservedPercent: 0 })
    expect(config.approvalHook).toBe(OTHER)
    expect(config.splitGroups.map(group => group.splits)).toEqual([src.reservedSplits, src.payoutSplits[0].splits])
    expect(config.fundAccessLimitGroups[0]).toEqual({ terminal: src.terminal, token: NATIVE_TOKEN, payoutLimits: [{ amount: parseEther('2'), currency: 1 }], surplusAllowances: [{ amount: 3n, currency: 2 }] })
  })
  it('sends a chosen rule-change notice as each chain\'s own deadline contract, and leaves an unchanged one alone', () => {
    const baseline = rules({ notice: '1day' })
    // The peer runs a contract this form does not know; only a changed notice replaces it.
    const peer = rules({ notice: 'custom' })
    const src = source(8453)
    src.entry.ruleset.approvalHook = OTHER
    expect(buildQueueDestinationConfig(rulesForQueueDestination(baseline, { ...baseline, weight: '9' }, peer, 1, 8453), 100, src, 8453).approvalHook).toBe(OTHER)
    const changed = rulesForQueueDestination(baseline, { ...baseline, notice: '3days' }, peer, 1, 8453)
    expect(changed.notice).toBe('3days')
    expect(buildQueueDestinationConfig(changed, 100, src, 8453).approvalHook).toBe(v6Address('JBDeadline3Days', 8453))
    expect(buildQueueDestinationConfig({ ...baseline, notice: '3days' }, 100, source(1), 1).approvalHook).toBe(v6Address('JBDeadline3Days', 1))
    expect(buildQueueDestinationConfig({ ...baseline, notice: 'none' }, 100, src, 8453).approvalHook).toBe(zeroAddress)
  })
  it('sends a changed issuance currency and asks only for the price pairs it adds', () => {
    const baseline = rules()
    const usd = rulesForQueueDestination(baseline, { ...baseline, baseCurrency: 2 }, rules(), 1, 8453)
    expect(buildQueueDestinationConfig(usd, 100, source(8453), 8453).metadata.baseCurrency).toBe(2)
    expect(buildQueueDestinationConfig(rules(), 100, source(8453), 8453).metadata.baseCurrency).toBe(source(8453).entry.metadata.baseCurrency)
    const eth = { ctx: { token: NATIVE_TOKEN, decimals: 18, currency: 61166 }, symbol: 'ETH' }
    // Priced in ETH already: nothing new to prove. Moving to USD needs ETH priced in USD.
    expect(newBaseFeedPairs([eth], 1, [1, 1])).toEqual([])
    const added = newBaseFeedPairs([eth], 1, [2, 2, 1])
    expect(added.length).toBeGreaterThan(0)
    expect(added.every(pair => [pair.pricingCurrency, pair.unitCurrency].includes(2))).toBe(true)
    expect(added.map(pair => [pair.aLabel, pair.bLabel].sort().join('/'))).toContain('ETH/USD')
  })
  it('maps canonical USDC limit amounts to peer token/currency/decimals and keeps peer allowances', () => {
    const baseline = rules({ limits: [{ ...rules().limits[0], token: USDC_ADDRESSES[1], symbol: 'USDC', currency: Number(BigInt(USDC_ADDRESSES[1]) & 0xffffffffn), decimals: 6 }] })
    const stage = { ...baseline, limits: [{ ...baseline.limits[0], amount: '12.34' }] }
    const peer = rules({ limits: [{ ...baseline.limits[0], token: USDC_ADDRESSES[8453], surplusAllowances: [{ amount: 71n, currency: 2 }] }] })
    const mapped = rulesForQueueDestination(baseline, stage, peer, 1, 8453)
    const config = buildQueueDestinationConfig(mapped, 100, source(8453), 8453)
    expect(config.fundAccessLimitGroups[0]).toMatchObject({ token: USDC_ADDRESSES[8453], payoutLimits: [{ amount: 12_340_000n, currency: Number(BigInt(USDC_ADDRESSES[8453]) & 0xffffffffn) }], surplusAllowances: [{ amount: 71n, currency: 2 }] })
  })
  it('retains untouched custom-token and multi-currency peer limits, and refuses to map edited custom tokens', () => {
    const peer = rules({ limits: [{ ...rules().limits[0], token: OTHER, symbol: 'CUSTOM', unrepresentableLimits: [{ amount: 99n, currency: 2 }] }] })
    const baseline = rules(), stage = rules({ pausePay: true })
    const mapped = rulesForQueueDestination(baseline, stage, peer, 1, 8453)
    expect(buildQueueDestinationConfig(mapped, 100, source(8453), 8453).fundAccessLimitGroups[0].payoutLimits).toEqual([{ amount: parseEther('2'), currency: 1 }, { amount: 99n, currency: 2 }])
    const customStage = { ...peer, limits: [{ ...peer.limits[0], amount: '3' }] }
    expect(() => rulesForQueueDestination(peer, customStage, peer, 1, 8453)).toThrow('mapping cannot be verified')
  })
  it('refuses to reinterpret an arbitrary payout currency when only its amount is edited', () => {
    const baseline = rules({ limits: [{ ...rules().limits[0], currency: 3 }] })
    const stage = { ...baseline, limits: [{ ...baseline.limits[0], amount: '4' }] }
    expect(() => rulesForQueueDestination(baseline, stage, rules(), 1, 8453)).toThrow('cross-chain unit cannot be verified')
  })
  it('keeps earlier peer terms until that stage changes them, including later returns to route baseline', () => {
    const baseline = rules({ reservedPct: '10' }), follower = rules({ reservedPct: '5', limits: [{ ...rules().limits[0], amount: '4' }] })
    const peer = rules({ reservedPct: '25', limits: [{ ...rules().limits[0], amount: '7' }] })
    const stages = queueDestinationStages(baseline, [baseline, follower, baseline], peer, 1, 8453, 'cycle')
    expect(stages.map(stage => stage.reservedPct)).toEqual(['25', '5', '10'])
    expect(stages.map(stage => stage.limits[0].amount)).toEqual(['7', '4', '2'])
  })
  it('applies a closing stage after preserving peer-only tokens and untouched earlier calendar/issuance', () => {
    const baseline = rules(), changed = rules({ reservedPct: '0' })
    const peer = rules({ duration: 172800, weight: '300', limits: [{ ...rules().limits[0], token: OTHER, symbol: 'CUSTOM' }] })
    const stages = queueDestinationStages(baseline, [changed], peer, 1, 8453, 'wait')
    expect(stages[0]).toMatchObject({ duration: 172800, weight: '300', limits: [{ token: OTHER, mode: 'limited' }] })
    expect(stages[1]).toMatchObject({ duration: 0, weight: '0', pausePay: true, limits: [{ token: OTHER, mode: 'none' }] })
  })
  it('rejects a peer with a non-final open-ended stage and respects different parent calendars', () => {
    const baseline = rules(), peer = rules({ duration: 0 })
    expect(() => queueDestinationStages(baseline, [baseline, rules({ weight: '50' })], peer, 1, 8453, 'cycle')).toThrow('non-final ruleset with no end')
    const primary = queueStageStarts({ parent: { start: 100, duration: 10 }, firstMust: 125, stages: [{ duration: 10 }], now: 110 })
    const destination = queueStageStarts({ parent: { start: 105, duration: 20 }, firstMust: 125, stages: [{ duration: 20 }], now: 110 })
    expect(primary.musts).toEqual(destination.musts)
    expect(primary.starts).toEqual([130])
    expect(destination.starts).toEqual([125])
  })
  it('wallet-action:queue-rulesets-across-selected-mainnets encodes each reviewed controller and project ID with the frozen destination config', () => {
    const calls = reviewedQueueCalls(currentReview, 'current')
    expect(calls.map(call => call.target)).toEqual([jbV6ContractAddress[JBCoreContracts.JBController][1], jbV6ContractAddress[JBCoreContracts.JBController][8453]])
    calls.forEach((call, index) => {
      const decoded = decodeFunctionData({ abi: jbControllerAbi, data: call.data })
      expect(decoded.functionName).toBe('queueRulesetsOf')
      expect(decoded.args?.[0]).toBe(index ? 303n : 101n)
      const normalized = (value: unknown) => JSON.stringify(value, (_key, item) => typeof item === 'bigint' ? item.toString() : typeof item === 'string' && item.startsWith('0x') ? item.toLowerCase() : item)
      expect(normalized(decoded.args?.[1])).toEqual(normalized(currentReview.destinations[index].configs))
    })
  })
  it('fingerprints mutable recipients and metadata, and fails closed on missing accounting contexts/custom terminals', async () => {
    const src = source(1), changed = source(1)
    changed.entry.metadata.dataHook = OTHER
    expect(queueSourceFingerprint(src)).not.toBe(queueSourceFingerprint(changed))
    changed.entry.metadata.dataHook = src.entry.metadata.dataHook
    changed.reservedSplits = [{ ...changed.reservedSplits[0], beneficiary: ACCOUNT }]
    expect(queueSourceFingerprint(src)).not.toBe(queueSourceFingerprint(changed))
    const calls = reviewedQueueCalls(currentReview, 'current')
    mocks.contexts.mockRejectedValueOnce(new Error('RPC unavailable'))
    await expect(calls[0].reverifyAuthority!()).rejects.toThrow('RPC unavailable')
    const read = reads.get(1)!, original = read.getMockImplementation() as (request: unknown) => unknown
    read.mockImplementation(async request => request.functionName === 'terminalsOf' ? [OTHER] : original(request))
    await expect(calls[0].reverifyAuthority!()).rejects.toThrow('custom terminal')
  })
})

describe('queue recovery after cancellation or partial execution', () => {
  async function mountSaved() {
    const journal = { scope: relayrCallsScope(reviewedQueueCalls(currentReview, 'current')), review: currentReview, action: 'current' as const }
    saveQueueJournal(journal)
    const peer = currentReview.destinations.at(-1)!
    const reloaded = readQueueJournal(`jbm:queue-rulesets:${peer.chainId}:${peer.projectId}`)!
    const completed = vi.fn()
    const discarded = vi.fn()
    const failed = vi.fn()
    let renderer!: ReactTestRenderer
    await act(async () => { renderer = create(<QueueRecovery journal={reloaded} onComplete={completed} onDiscard={discarded} onError={failed} />) })
    return { renderer, completed, discarded, journal, failed }
  }
  const labels = (renderer: ReactTestRenderer) => renderer.root.findAllByType('button').map(button => JSON.stringify(button.props.children))
  const button = (renderer: ReactTestRenderer, label: string) => renderer.root.findAllByType('button').find(item => item.props.children === label)!
  it('shows the saved funding transaction without requesting a second payment on mount', async () => {
    const hash = `0x${'ab'.repeat(32)}`
    mocks.loadSession.mockReturnValue({ paymentStatus: 'submitted', paymentChainId: 8453, paymentHash: hash, records: [] })
    const { renderer } = await mountSaved()
    const links = renderer.root.findAllByType('a').map(link => link.props.href)
    expect(links).toContain(`https://basescan.org/tx/${hash}`)
    expect(renderer.root.findAllByType('img').some(img => img.props.src?.includes('orange-juice-yoyo'))).toBe(true)
    expect(mocks.runAuthorityCalls).not.toHaveBeenCalled()
    expect(button(renderer, 'Resume').props.disabled).toBe(false)
  })

  it('resumes only under the destinations\' locks: another tab holding one sends nothing', async () => {
    const { renderer, completed, failed } = await mountSaved()
    vi.stubGlobal('navigator', { locks: { request: async (_name: string, options: { ifAvailable?: boolean }, run: (lock: object | null) => Promise<unknown>) => run(options.ifAvailable ? null : {}) } })
    await act(async () => { await button(renderer, 'Resume').props.onClick() })
    expect(mocks.runAuthorityCalls).not.toHaveBeenCalled()
    expect(JSON.stringify(renderer.toJSON())).toContain('already running in another tab')
    expect(failed).toHaveBeenCalledOnce()
    expect(completed).not.toHaveBeenCalled()
    await act(async () => renderer.unmount())
  })

  it('hands the destinations\' locks to the resumed send', async () => {
    const { renderer, completed } = await mountSaved()
    await act(async () => { await button(renderer, 'Resume').props.onClick() })
    expect(mocks.runAuthorityCalls.mock.calls[0][0].locks).toHaveLength(currentReview.destinations.length)
    expect(completed).toHaveBeenCalledOnce()
    await act(async () => renderer.unmount())
  })

  it('notifies the query owner after a failed recovery without claiming completion or discarding it', async () => {
    const { renderer, completed, failed } = await mountSaved()
    mocks.runAuthorityCalls.mockRejectedValue(new Error('The next destination is unavailable.'))
    await act(async () => { await button(renderer, 'Resume').props.onClick() })
    expect(failed).toHaveBeenCalledOnce()
    expect(completed).not.toHaveBeenCalled()
    expect(storage.size).toBe(2)
    await act(async () => renderer.unmount())
  })
  it('offers Discard, with its one line, beside resuming once the earlier signature may already have run, and keeps the saved review', async () => {
    mocks.loadSession.mockReturnValue({ paymentStatus: 'unpaid', discardable: 'ran' })
    const { renderer, completed, discarded, journal } = await mountSaved()
    expect(JSON.stringify(renderer.toJSON())).toContain('may already have run. Check the project, then discard it to review it again.')
    expect(labels(renderer)).toEqual(['"Discard"', '"Resume"'])
    mocks.discard.mockImplementation(async () => { mocks.loadSession.mockReturnValue(null) })
    await act(async () => { await button(renderer, 'Discard').props.onClick() })
    expect(mocks.discard).toHaveBeenCalledWith(journal.scope)
    expect(storage.size).toBe(2)
    expect(discarded).toHaveBeenCalledOnce()
    expect(completed).not.toHaveBeenCalled()
    expect(mocks.runAuthorityCalls).not.toHaveBeenCalled()
    // The saved review is the draft: reviewed again with new signatures, or set aside to edit afresh.
    expect(labels(renderer)).toEqual(['"Review again"', '"Edit rules"'])
    await act(async () => { await button(renderer, 'Review again').props.onClick() })
    expect(mocks.runAuthorityCalls).toHaveBeenCalledOnce()
    expect(mocks.runAuthorityCalls.mock.calls[0][0].calls.map((call: { data: string }) => call.data))
      .toEqual(reviewedQueueCalls(currentReview, 'current').map(call => call.data))
    expect(mocks.resume).not.toHaveBeenCalled()
    expect(completed).toHaveBeenCalledOnce()
    expect(storage.size).toBe(0)
    await act(async () => renderer.unmount())
  })
  it('says the saved payment could not be matched, beside resuming, once every request expired unused', async () => {
    mocks.loadSession.mockReturnValue({ paymentStatus: 'submitted', discardable: 'expired', paymentUnmatched: true })
    const { renderer } = await mountSaved()
    const text = JSON.stringify(renderer.toJSON())
    expect(text).toContain('The saved payment couldn\'t be matched to this action and isn\'t refunded. Discard it to review it again.')
    expect(text).not.toContain('expired without running')
    expect(labels(renderer)).toEqual(['"Discard"', '"Resume"'])
    await act(async () => renderer.unmount())
  })
  it('offers Discard after the changed line, and sets the saved review aside only when asked', async () => {
    mocks.loadSession.mockReturnValue({ paymentStatus: 'unpaid', discardable: 'changed' })
    const { renderer, discarded, journal } = await mountSaved()
    expect(JSON.stringify(renderer.toJSON())).toContain('The project changed since this review.')
    expect(labels(renderer)).toEqual(['"Discard"', '"Resume"'])
    mocks.discard.mockImplementation(async () => { mocks.loadSession.mockReturnValue(null) })
    await act(async () => { await button(renderer, 'Discard').props.onClick() })
    expect(mocks.discard).toHaveBeenCalledWith(journal.scope)
    expect(storage.size).toBe(2)
    await act(async () => { await button(renderer, 'Edit rules').props.onClick() })
    expect(storage.size).toBe(0)
    expect(discarded).toHaveBeenCalledTimes(2)
    expect(mocks.runAuthorityCalls).not.toHaveBeenCalled()
    await act(async () => renderer.unmount())
  })
  it('keeps no saved review when its submission published nothing, and keeps it while its bundle is pending', async () => {
    mocks.loadSession.mockReturnValue(null)
    mocks.runAuthorityCalls.mockRejectedValueOnce(new Error('Signature declined'))
    await expect(submitQueueReview(currentReview, 'current', vi.fn(), flow)).rejects.toThrow('Signature declined')
    expect(storage.size).toBe(0)
    mocks.runAuthorityCalls.mockImplementationOnce(async () => {
      mocks.loadSession.mockReturnValue({ paymentStatus: 'unpaid' })
      throw new Error('Funding chain selection cancelled. Nothing was sent.')
    })
    await expect(submitQueueReview(currentReview, 'current', vi.fn(), flow)).rejects.toThrow(/cancelled/)
    expect(storage.size).toBe(2)
  })
  it('never offers Discard while the saved signature could still run', async () => {
    const { renderer } = await mountSaved()
    expect(labels(renderer)).toEqual(['"Resume"'])
    await act(async () => renderer.unmount())
  })
  it('starts over once signatures that were never paid for expired, and opens the editor', async () => {
    mocks.loadSession.mockReturnValue({ paymentStatus: 'unpaid', createdAt: 1 })
    const { renderer } = await mountSaved()
    expect(labels(renderer)).toEqual(['"Resume"', '"Start over"'])
    mocks.discard.mockImplementation(async () => { mocks.loadSession.mockReturnValue(null) })
    await act(async () => { await renderer.root.findAllByType('button')[1].props.onClick() })
    expect(mocks.discard).toHaveBeenCalledOnce()
    expect(mocks.runAuthorityCalls).not.toHaveBeenCalled()
    expect(storage.size).toBe(0)
    await act(async () => renderer.unmount())
  })
  it('offers Start over in an open form the moment its signatures expire', async () => {
    // A second of the 47 hours left: a busy full run can take tens of milliseconds to mount.
    const left = 47 * 60 * 60 * 1_000 - 1_000
    mocks.loadSession.mockReturnValue({ paymentStatus: 'unpaid', createdAt: Date.now() - left })
    const { renderer } = await mountSaved()
    expect(labels(renderer)).toEqual(['"Resume"'])
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 1_100)) })
    expect(labels(renderer)).toEqual(['"Resume"', '"Start over"'])
    await act(async () => renderer.unmount())
  })
  it('reloads the exact unpaid review from either peer and resumes original calls after live validation', async () => {
    const { renderer, completed } = await mountSaved()
    expect(storage.has('jbm:queue-rulesets:1:101')).toBe(true)
    expect(storage.has('jbm:queue-rulesets:8453:303')).toBe(true)
    await act(async () => { await renderer.root.findByType('button').props.onClick() })
    expect(mocks.runAuthorityCalls).toHaveBeenCalledOnce()
    expect(mocks.runAuthorityCalls.mock.calls[0][0].calls.map((call: { data: string }) => call.data)).toEqual(reviewedQueueCalls(currentReview, 'current').map(call => call.data))
    expect(mocks.resume).not.toHaveBeenCalled()
    expect(completed).toHaveBeenCalledOnce()
    expect(storage.size).toBe(0)
    await act(async () => renderer.unmount())
  })
  it('refuses funding an unpaid old review if mutable splits changed and keeps the saved recovery aliases', async () => {
    const { renderer, completed } = await mountSaved()
    currentReview.destinations[1].source.reservedSplits = [{ ...currentReview.destinations[1].source.reservedSplits[0], beneficiary: ACCOUNT }]
    await act(async () => { await renderer.root.findByType('button').props.onClick() })
    expect(completed).not.toHaveBeenCalled()
    expect(JSON.stringify(renderer.toJSON())).toContain('rules changed on Base')
    expect(storage.size).toBe(2)
    await act(async () => renderer.unmount())
  })
  it('pays a bundle whose payment reverted again through its original calls, not the saved-bundle check', async () => {
    mocks.loadSession.mockReturnValue({ paymentStatus: 'reverted' })
    const { renderer, completed } = await mountSaved()
    await act(async () => { await renderer.root.findByType('button').props.onClick() })
    expect(mocks.runAuthorityCalls).toHaveBeenCalledOnce()
    expect(mocks.runAuthorityCalls.mock.calls[0][0].calls.map((call: { data: string }) => call.data)).toEqual(reviewedQueueCalls(currentReview, 'current').map(call => call.data))
    expect(mocks.resume).not.toHaveBeenCalled()
    expect(completed).toHaveBeenCalledOnce()
    await act(async () => renderer.unmount())
  })
  it('resumes a paid partial bundle through its original calls, which the router proves before any recheck', async () => {
    mocks.loadSession.mockReturnValue({ paymentStatus: 'confirmed' })
    const { renderer, completed, journal } = await mountSaved()
    mocks.current.mockRejectedValue(new Error('Already queued / inaccessible'))
    // The router proves a paid bundle before any recheck.
    mocks.runAuthorityCalls.mockResolvedValueOnce({ directResults: [], relayrGroups: 1, relayrResults: [], safeResults: [] })
    await act(async () => { await renderer.root.findByType('button').props.onClick() })
    // Its action can sign the calls again once every request expired unused (amended ruling R114).
    expect(mocks.runAuthorityCalls).toHaveBeenCalledOnce()
    expect(mocks.runAuthorityCalls.mock.calls[0][0].calls.map((call: { data: string }) => call.data)).toEqual(reviewedQueueCalls(journal.review, journal.action).map(call => call.data))
    expect(mocks.resume).not.toHaveBeenCalled()
    expect(mocks.current).not.toHaveBeenCalled()
    expect(completed).toHaveBeenCalledOnce()
    await act(async () => renderer.unmount())
  })
  it('resumes saved testnet results without rerouting after live eligibility changes', async () => {
    currentReview = review([11155111, 84532])
    installReads()
    mocks.loadSession.mockReturnValue({ paymentStatus: 'confirmed', records: [{ chainId: 11155111, status: 'confirmed' }, { chainId: 84532, status: 'pending' }] })
    const { renderer, completed, journal } = await mountSaved()
    mocks.identity.mockResolvedValue({ kind: 'safe', owners: [ACCOUNT] })
    mocks.current.mockRejectedValue(new Error('Live reads are unavailable'))
    mocks.runAuthorityCalls.mockResolvedValueOnce({ directResults: [], relayrGroups: 1, relayrResults: [], safeResults: [] })
    await act(async () => { await renderer.root.findByType('button').props.onClick() })
    expect(mocks.runAuthorityCalls).toHaveBeenCalledOnce()
    expect(mocks.runAuthorityCalls.mock.calls[0][0].calls.map((call: { data: string }) => call.data)).toEqual(reviewedQueueCalls(journal.review, journal.action).map(call => call.data))
    expect(mocks.resume).not.toHaveBeenCalled()
    expect(mocks.current).not.toHaveBeenCalled()
    expect(completed).toHaveBeenCalledOnce()
    await act(async () => renderer.unmount())
  })
})

const queueHash = `0x${'ab'.repeat(32)}` as const
const initializedAbi = parseAbi(['event RulesetInitialized(uint256 indexed rulesetId, uint256 indexed projectId, uint256 indexed basedOnId, address caller)'])
function queueReceipt(reviewed: Review, secondParent = 501n) {
  const destination = reviewed.destinations[0]
  return { logs: [501n, 502n].map((rulesetId, index) => ({
    address: jbV6ContractAddress[JBCoreContracts.JBRulesets][destination.chainId],
    topics: encodeEventTopics({ abi: initializedAbi, eventName: 'RulesetInitialized', args: { rulesetId, projectId: BigInt(destination.projectId), basedOnId: index ? secondParent : 50n } }),
    data: encodeAbiParameters([{ type: 'address' }], [destination.controller]),
  })) }
}
function stagedReview(): Review {
  const prepared = review([1])
  prepared.destinations[0].configs.push({ ...prepared.configs[0], mustStartAtOrAfter: 2_000_086_400 })
  prepared.destinations[0].starts.push(2_000_086_400)
  return prepared
}

describe('frozen queue stage schedules', () => {
  it('accepts a live 299-second direct/Safe window and refuses it only for Relayr signing', () => {
    const now = 2_000_000_000
    expect(() => assertQueueExecutionWindow(now + 299, false, now)).not.toThrow()
    expect(() => assertQueueExecutionWindow(now + 299, true, now)).toThrow(/cross-chain signing/)
    expect(() => assertQueueExecutionWindow(now, false, now)).toThrow(/expired/)
    expect(() => assertQueueExecutionWindow(now, true, now)).toThrow(/expired/)
  })

  it.each([null, { paymentStatus: 'unpaid', discardable: 'ran' }])('retains a confirmed unverified result without offering edits or another send (%j)', async session => {
    const prepared = stagedReview()
    const result = { directResults: [queueHash], relayrGroups: 0, relayrResults: [], safeResults: [] }
    const journal = { scope: relayrCallsScope(reviewedQueueCalls(prepared, 'current')), review: prepared, action: 'current' as const, result }
    mocks.loadSession.mockReturnValue(session)
    saveQueueJournal(journal)
    mocks.receipt.mockResolvedValue(queueReceipt(prepared, 50n))
    const complete = vi.fn(), discard = vi.fn()
    let renderer!: ReactTestRenderer
    await act(async () => { renderer = create(<QueueRecovery journal={journal} onComplete={complete} onDiscard={discard} />) })
    try {
      expect(renderer.root.findAllByType('button').map(node => node.props.children)).toEqual(['Verify queued rules'])
      await act(async () => { await renderer.root.findByType('button').props.onClick() })
      expect(JSON.stringify(renderer.toJSON())).toContain('ruleset order could not be verified')
      expect(readQueueJournal('jbm:queue-rulesets:1:101')!.result).toEqual(result)
      expect(renderer.root.findAllByType('button').map(node => node.props.children)).toEqual(['Verify queued rules'])
      expect(mocks.runAuthorityCalls).not.toHaveBeenCalled()
      expect(complete).not.toHaveBeenCalled()
      expect(discard).not.toHaveBeenCalled()
    } finally { await act(async () => renderer.unmount()) }
  })

  it('verifies a mixed direct EOA and queued Safe result using chain-tagged direct hashes', async () => {
    const prepared = stagedReview()
    const safeDestination = review([8453]).destinations[0]
    safeDestination.authority = OTHER
    safeDestination.configs.push({ ...safeDestination.configs[0], mustStartAtOrAfter: 2_000_086_400 })
    safeDestination.starts.push(2_000_086_400)
    prepared.destinations.push(safeDestination)
    const result = {
      directResults: [queueHash], directResultDetails: [{ chainId: 1 as const, hash: queueHash }],
      relayrGroups: 0, relayrResults: [],
      safeResults: [{ chainId: 8453 as const, mode: 'service' as const, status: 'queued' as const, nonce: 0, safeTxHash: queueHash }],
    }
    mocks.receipt.mockResolvedValueOnce(queueReceipt(prepared))
    await expect(verifyQueuedStageOrder(prepared, result)).resolves.toBeUndefined()
    expect(mocks.receipt).toHaveBeenCalledExactlyOnceWith({ hash: queueHash })
  })

  it('does not guess a chain for untagged direct hashes in a mixed saved result', async () => {
    const prepared = stagedReview()
    prepared.destinations.push(review([8453]).destinations[0])
    await expect(verifyQueuedStageOrder(prepared, { directResults: [queueHash], relayrGroups: 0, relayrResults: [], safeResults: [] }))
      .rejects.toThrow(/execution could not be verified/)
    expect(mocks.receipt).not.toHaveBeenCalled()
  })

  it('refuses fresh signing of a saved batch with relative follower starts', async () => {
    const prepared = stagedReview()
    prepared.destinations[0].configs[1].mustStartAtOrAfter = 0
    await expect(reviewedQueueCalls(prepared, 'current')[0].reverifyAuthority!()).rejects.toThrow(/fixed stage schedule/)
  })

  it('retains the execution deadline through saved review and rejects expired wallet boundaries', async () => {
    const prepared = stagedReview()
    const deadline = Math.floor(Date.now() / 1000) + 300
    prepared.destinations[0].validUntil = deadline
    const calls = reviewedQueueCalls(prepared, 'current')
    expect(calls[0].deadline).toBe(deadline)
    await expect(calls[0].onSending!('direct')).resolves.toBeUndefined()
    await expect(calls[0].onSending!('safe-connector')).resolves.toBeUndefined()
    const scope = relayrCallsScope(calls)
    saveQueueJournal({ scope, review: prepared, action: 'current' })
    expect(readQueueJournal('jbm:queue-rulesets:1:101')!.review.destinations[0].validUntil).toBe(deadline)
    prepared.destinations[0].validUntil = Math.floor(Date.now() / 1000) - 1
    await expect(reviewedQueueCalls(prepared, 'current')[0].reverifyAuthority!()).rejects.toThrow(/schedule has expired/)
    await expect(reviewedQueueCalls(prepared, 'current')[0].onSending!('direct')).rejects.toThrow(/schedule has expired/)
  })

  it('verifies each confirmed follower inherits from the preceding queued ruleset', async () => {
    const prepared = stagedReview()
    const result = { directResults: [queueHash], relayrGroups: 0, relayrResults: [], safeResults: [] }
    mocks.receipt.mockResolvedValueOnce(queueReceipt(prepared))
    await expect(verifyQueuedStageOrder(prepared, result)).resolves.toBeUndefined()
    mocks.receipt.mockResolvedValueOnce(queueReceipt(prepared, 50n))
    await expect(verifyQueuedStageOrder(prepared, result)).rejects.toThrow(/ruleset order could not be verified/)
  })

  it('refuses an internally ordered receipt whose first ruleset uses a different reviewed parent', async () => {
    const prepared = stagedReview()
    prepared.destinations[0].expectedFirstParentId = 49n
    mocks.receipt.mockResolvedValueOnce(queueReceipt(prepared))
    await expect(verifyQueuedStageOrder(prepared, { directResults: [queueHash], relayrGroups: 0, relayrResults: [], safeResults: [] }))
      .rejects.toThrow(/ruleset order could not be verified/)
  })

  it('keeps the hashes the wallet returned after its lock lapsed, under a fresh lock, so a resume never sends the queue again', async () => {
    const prepared = stagedReview()
    const result = { directResults: [queueHash], relayrGroups: 0, relayrResults: [], safeResults: [] }
    const leases = lapsingLocksForTests()
    vi.stubGlobal('navigator', { locks: leases.locks })
    mocks.runAuthorityCalls.mockImplementationOnce(async () => {
      expect(readQueueJournal('jbm:queue-rulesets:1:101')?.result).toBeUndefined()
      leases.lapse()
      return result
    })
    await expect(submitQueueReview(prepared, 'current', vi.fn(), flow)).rejects.toMatchObject({ code: 'LOCK_LOST' })
    await vi.waitFor(() => expect(readQueueJournal('jbm:queue-rulesets:1:101')?.result).toEqual(result))
  })

  it('recovers a confirmed ancestry check without resubmitting the saved queue', async () => {
    const prepared = stagedReview()
    const result = { directResults: [queueHash], relayrGroups: 0, relayrResults: [], safeResults: [] }
    mocks.runAuthorityCalls.mockResolvedValueOnce(result)
    mocks.receipt.mockRejectedValueOnce(new Error('RPC unavailable'))
    await expect(submitQueueReview(prepared, 'current', vi.fn(), flow)).rejects.toThrow('RPC unavailable')
    const saved = readQueueJournal('jbm:queue-rulesets:1:101')!
    expect(saved.result).toEqual(result)
    mocks.runAuthorityCalls.mockClear()
    mocks.receipt.mockResolvedValueOnce(queueReceipt(prepared))
    const complete = vi.fn()
    let renderer!: ReactTestRenderer
    await act(async () => { renderer = create(<QueueRecovery journal={saved} onComplete={complete} onDiscard={vi.fn()} />) })
    try {
      const button = renderer.root.findAllByType('button').find(node => node.children.includes('Verify queued rules'))!
      await act(async () => { await button.props.onClick() })
      expect(mocks.runAuthorityCalls).not.toHaveBeenCalled()
      expect(complete).toHaveBeenCalledWith(result)
      expect(readQueueJournal('jbm:queue-rulesets:1:101')).toBeNull()
    } finally { await act(async () => renderer.unmount()) }
  })
})
