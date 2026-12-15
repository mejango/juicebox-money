// @vitest-environment jsdom

/**
 * A payment is built for the account that reviewed it: its beneficiary or swap
 * recipient, and the owner of its approvals. When the wallet switches to
 * another account before the payment is confirmed, that account must not pay
 * for the first one's tokens. Nothing reaches the wallet, and the payment
 * dialog says why.
 *
 * The real useReviewedAction and core's reviewed run run here; only the wallet,
 * the RPC and the app review are fakes.
 */

import { JBCoreContracts, jb721TiersHookAbi, jbMultiTerminalAbi, jbV6ContractAddress, USDC_ADDRESSES } from '@bananapus/nana-sdk-core'
import { SAFE_EXEC_ABI } from '@/lib/safe-service-config'
import { knownPaymentRouterEntries } from '@/lib/payment-router-entry'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { encodeAbiParameters, encodeEventTopics, encodeFunctionData, erc20Abi, toEventSelector, zeroAddress, type Abi, type Address } from 'viem'
import { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFIFA_RECOVERY_QUERY_PREFIX, defifaWriteNamespace, readDefifaWriteRecovery } from '@/lib/defifa-write-recovery'
import {
  addPermit2PayMetadata,
  buildDefifaPayMetadata,
  buildPayTx,
  PAY_QUOTE_FAILED_MESSAGE,
  PAY_SWAP_QUOTE_FAILED_MESSAGE,
  PaySwapQuoteFailedError,
} from '@bananapus/nana-sdk-core/v6'
import {
  HELD_AWAY_SUCCESS_LINE, HELD_CONFIRMING_LINE, HELD_EXIT_LABEL, HELD_RELEASED_ELSEWHERE_LINE, HELD_RELEASED_LINE, HELD_SEND_AGAIN_LABEL,
  SAVED_ATTEMPT_CHECK_LINE, SAVED_ATTEMPT_UNREADABLE_LINE, WRITE_HOLD_IN_TAB_LINE, WRITE_HOLD_PENDING_LINE,
} from '@bananapus/nana-sdk-core/review'

const ALICE = '0x1111111111111111111111111111111111111111' as Address
const BOB = '0x2222222222222222222222222222222222222222' as Address
const NATIVE = '0x000000000000000000000000000000000000EEEe' as Address
const USDC = '0x4444444444444444444444444444444444444444' as Address
const TERMINAL = '0x5555555555555555555555555555555555555555' as Address
const CHANGED = 'The connected account changed. Review again.'

const displayQueries = new QueryClient()
/** The app's query defaults (Providers), for the real prepareUserPay query. */
const prepareQueries = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, refetchOnWindowFocus: false } } })

const PREPARED_DEFAULT = vi.hoisted(() => ({
  metadata: `0x${'ab'.repeat(32)}` as `0x${string}`,
  preview: { beneficiaryTokenCount: 10n ** 21n, reservedTokenCount: 0n },
  minReturnedTokens: 7n * 10n ** 20n,
  minimumBasis: "buyback" as const,
}))
// Its minimum is deliberately not 99% of the preview: the panel sends what prepareUserPay returns.
const PREPARED = PREPARED_DEFAULT
const m = vi.hoisted(() => ({
  symbol: 'TKN',
  token: 'native' as 'native' | 'erc20',
  /** Connected as a Safe app, whose Safe is the account. */
  safe: false,
  waitForSafeExecutionHash: (() => Promise.reject(new Error('unset'))) as (...args: unknown[]) => Promise<unknown>,
  /** Ends nothing unless a test says so. */
  watchSafeProposal: (() => new Promise(() => {})) as (...args: unknown[]) => Promise<unknown>,
  /** Query answers a test sets in place of the defaults, by key. */
  queries: {} as Record<string, unknown>,
  realNativeRecovery: false,
  realShopRoutes: false,
  nativePrepared: null as unknown,
  /** The SDK's prepareUserPay, run by the real query. */
  prepareUserPay: (async () => PREPARED_DEFAULT) as (...args: unknown[]) => Promise<unknown>,
  /** The SDK's best-route rule, for a project that lists more than one entry for a token. */
  prepareBestUserPay: (async () => null) as (...args: unknown[]) => Promise<unknown>,
  /** Drive the real shop cart, not the empty stand-in. */
  realCart: false,
  /** Offer buying ETH with dollars in the token select. */
  /** The onchain sucker group the SDK reads from the registries. */
  resolveSuckers: (async () => []) as (...args: unknown[]) => Promise<unknown>,
  /** The chain the fake wallet is on; a switch moves it. */
  walletChain: 1,
  /** The SDK's fresh read of the chain's active pay hook, when a test changes it; otherwise the inventory's own collection. */
  resolveActiveHook: null as null | ((...args: unknown[]) => Promise<unknown>),
}))
/** The collection the inventory fixture shows, which payments mint from unless a test says otherwise. */
const inventoryCollection = () => (m.queries.nativeInventory as { data?: { hook?: Address } | null } | undefined)?.data?.hook ?? null

vi.mock('@/providers/Providers', () => ({ wagmiConfig: {} }))
vi.mock('@wagmi/core', async importOriginal => {
  const { wallet, walletActions } = await import('../support/fake-wallet')
  return {
    ...(await importOriginal<typeof import('@wagmi/core')>()),
    ...walletActions,
    getAccount: () => ({ address: wallet.account, chainId: m.walletChain }),
  }
})
vi.mock('wagmi', async () => {
  const { walletHooks } = await import('../support/fake-wallet')
  return {
    ...walletHooks,
    useConfig: () => ({}),
    useSignTypedData: () => ({ signTypedDataAsync: vi.fn() }),
  }
})
vi.mock('@/hooks/usePayPublicClient', async () => {
  const { usePublicClient } = await import('wagmi')
  return { usePayPublicClient: (chainId: number) => usePublicClient({ chainId } as never) }
})
vi.mock('@/hooks/useWallet', async () => {
  const { useFakeWallet } = await import('../support/fake-wallet')
  return { useWallet: useFakeWallet }
})
vi.mock('@/lib/transaction-review', async importOriginal => {
  const { wallet } = await import('../support/fake-wallet')
  return {
    ...(await importOriginal<typeof import('@/lib/transaction-review')>()),
    requestContractTransactionReview: wallet.requestReview,
  }
})
vi.mock('@/lib/safe-connector', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/safe-connector')>()),
  isSafeConnection: () => m.safe,
  useSafeConnection: () => m.safe,
  findPendingSafeAppProposal: async () => null,
  // The reply is the Safe app's proposal, never an execution.
  atOnceExecution: async () => null,
  waitForSafeExecutionHash: (...args: unknown[]) => m.waitForSafeExecutionHash(...args),
  watchSafeProposal: (...args: unknown[]) => m.watchSafeProposal(...args),
}))
vi.mock('@tanstack/react-query', async importOriginal => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>()
  return { ...actual, useQueryClient: () => displayQueries,
    useQuery: (options: Parameters<typeof actual.useQuery>[0]) => options.queryKey[0] === 'prepareUserPay'
      ? actual.useQuery(options, prepareQueries)
      : options.queryKey[0] === 'suckerGroup' || (m.realShopRoutes && options.queryKey[0] === 'payShopRoutes')
      ? actual.useQuery({ ...options, retry: false }, displayQueries)
      : m.realNativeRecovery && options.queryKey[0] === DEFIFA_RECOVERY_QUERY_PREFIX[0]
      ? actual.useQuery(options, displayQueries)
      : query(String(options.queryKey[0] === 'projectDisplay' ? options.queryKey[4] : options.queryKey[0])),
  }
})
vi.mock('@/hooks/useShop721', async original => ({
  ...(await original<typeof import('@/hooks/useShop721')>()),
  useShop721Media: () => ({ data: m.queries.shopMedia }),
  useShop721: () => ({ data: null, isSuccess: true, ...m.queries.nativeInventory as object }),
}))
vi.mock('@bananapus/nana-sdk-core', async original => ({
  ...(await original<typeof import('@bananapus/nana-sdk-core')>()),
  resolveSuckers: (...args: unknown[]) => m.resolveSuckers(...args),
}))
vi.mock('@bananapus/nana-sdk-core/v6', async original => {
  const actual = await original<typeof import('@bananapus/nana-sdk-core/v6')>()
  return { ...actual, getProjectNftInventory: vi.fn(async () => null),
    resolveProject721Hook: async (...args: unknown[]) => {
      if (m.resolveActiveHook) return m.resolveActiveHook(...args)
      const hook = inventoryCollection()
      return hook ? { hook, store: hook, ruleset: null } : null
    },
    prepareUserPay: (...args: unknown[]) => m.prepareUserPay(...args),
    prepareBestUserPay: (...args: unknown[]) => m.prepareBestUserPay(...args),
    prepareDefifaPay: (...args: Parameters<typeof actual.prepareDefifaPay>) => m.nativePrepared ? Promise.resolve(m.nativePrepared) : actual.prepareDefifaPay(...args),
  }
})
const permit = vi.hoisted(() => ({ sign: (async () => { throw new Error('unset') }) as (...args: unknown[]) => Promise<unknown> }))
// Core shows and signs the allowance; the panel's part is when it asks and what it sends.
vi.mock('@/lib/pay-authorization', async original => ({
  ...(await original<typeof import('@/lib/pay-authorization')>()),
  signPayAuthorization: (...args: unknown[]) => permit.sign(...args),
}))
vi.mock('@/hooks/useProjectTokenSymbol', () => ({
  useProjectTokenSymbol: () => ({ data: { symbol: m.symbol } }),
}))
vi.mock('@/hooks/useTokenBalance', () => ({ useTokenBalance: () => ({ balance: 10n ** 24n }) }))
vi.mock('@/components/project/ShopCartProvider', async original => {
  const actual = await original<typeof import('@/components/project/ShopCartProvider')>()
  const empty = { countsByChain: {}, quantities: {}, items: {}, count: 0, setQuantity: () => {}, registerItem: () => {}, clear: () => {} }
  return { ...actual, useShopCart: (...args: Parameters<typeof actual.useShopCart>) => (m.realCart ? actual.useShopCart(...args) : empty) }
})
vi.mock('@/providers/preload-sign-in', () => ({ preloadSignIn: () => {} }))
vi.mock('@/components/project/MarketSection', () => ({ resolveMarket: vi.fn() }))
vi.mock('@/components/project/FundingChart', () => ({ FundingChart: () => null }))
vi.mock('@/components/project/TokenPanel', () => ({ TokenPanel: () => null }))
vi.mock('@/components/ui/ModalShell', () => ({
  ModalShell: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}))
vi.mock('@/components/ui/TxProgress', async original =>
  (await import('../support/tx-progress')).testTxProgress(await original<typeof import('@/components/ui/TxProgress')>()))

const contextFor = (token: 'native' | 'erc20') =>
  token === 'native'
    ? { token: NATIVE, decimals: 18, currency: 61166, symbol: 'ETH', terminal: TERMINAL, viaRouter: false }
    : { token: USDC, decimals: 6, currency: 909516616, symbol: 'USDC', terminal: TERMINAL, viaRouter: false }

/** A shop as the Shop tab's reader returns it, from the fields a checkout reads. */
function inventoryOf(shop: { hook: Address; idTarget: Address; pricingCurrency: number; pricingDecimals: number; tiers: { id: number; price: bigint; discountPercent: number; remaining: number; initial: number; cantBuyWithCredits: boolean; category?: number; splitPercent?: number }[] } | null) {
  return {
    isSuccess: true, isError: false, refetch: vi.fn(),
    data: shop && {
      protocol: 'jb721', hook: shop.hook, idTarget: shop.idTarget, cashOutEnabled: false, transfersPaused: null, transferPauseByStage: null, configFlags: null,
      pricing: { currency: shop.pricingCurrency, decimals: shop.pricingDecimals, symbol: 'ETH' },
      tiers: shop.tiers.map(tier => ({ category: 1, reserveFrequency: 0, votingUnits: 0n, splitPercent: 0, encodedIpfsUri: `0x${'0'.repeat(64)}`, resolvedUri: '', ...tier, flags: { cantBuyWithCredits: tier.cantBuyWithCredits } })),
    },
  }
}

function query(key: string) {
  if (key in m.queries) return m.queries[key]
  switch (key) {
    case 'payNftProtocol':
      return { data: null, isSuccess: true, isError: false, refetch: vi.fn() }
    case 'paySurface':
      return {
        data: { contexts: [contextFor(m.token)], rulesetStart: 0, pausePay: false, terminals: [TERMINAL], unknown: [] },
        isError: false,
      }
    // No plan read: the panel asks for the exact approval, as it does for a contract wallet.
    case 'payAuthorization':
      return { data: undefined, refetch: vi.fn(async () => ({ data: undefined })) }
    case 'payShopCredits':
      return { data: 0n, isLoading: false }
    // The chain's active pay hook: the inventory's own collection unless a test says otherwise.
    case 'payActiveNftHook':
      return { data: inventoryCollection(), isSuccess: true, isError: false, isFetching: false, refetch: vi.fn() }
    default:
      return {
        data: undefined, isFetching: false, isFetched: false, isError: false, isLoading: false,
        isPlaceholderData: false, isStale: false, refetch: vi.fn(async () => ({})),
      }
  }
}

import { sentHash, wallet } from '../support/fake-wallet'
import { OverviewTab } from '@/components/project/OverviewTab'
import { OverviewShopPreviewHost } from '@/components/project/ShopCartProvider'
import { PayPanel } from '@/components/project/PayPanel'
import { clearSuckerGroups } from '@/lib/sucker-group'
import { REVIEW_CLOSED_LINE } from '@/hooks/useReviewedAction'
import { NFT_AUTHORITY_UNREAD_LINE, NFT_COLLECTION_CHANGED_LINE } from '@/lib/nft-checkout-authority'
import { chainName } from '@/lib/urn'

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  m.symbol = 'TKN'
  wallet.reset()
  wallet.holdReviews()
  wallet.connect(ALICE)
  m.token = 'native'
  m.safe = false
  m.queries = {}
  m.realNativeRecovery = false
  m.realShopRoutes = false
  m.nativePrepared = null
  m.prepareUserPay = vi.fn(async () => PREPARED)
  m.prepareBestUserPay = vi.fn(async () => null)
  m.realCart = false
  m.resolveActiveHook = null
  m.resolveSuckers = async () => []
  m.walletChain = 1
  clearSuckerGroups()
  displayQueries.clear()
  prepareQueries.clear()
  localStorage.clear()
  m.watchSafeProposal = () => new Promise(() => {})
  // Safe's service queues nothing before a proposal.
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ count: 0, next: null, previous: null, results: [] }))))
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

/** Let timers, animation frames and effects run until `done` holds. */
async function waitUntil(done: () => boolean) {
  for (let attempt = 0; attempt < 40 && !done(); attempt++) {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 25))
    })
  }
}

function button(label: string, required = true): HTMLButtonElement {
  const found = [...host.querySelectorAll('button')].find(item => item.textContent === label)
  if (required) expect(found, label).toBeDefined()
  return found!
}

// The dialog's own button: the form may show a read's Try again link at the same time.
const dialogButton = (label: string) => [...host.querySelectorAll('[data-tx-confirm] > button')].find(item => item.textContent === label)

async function click(label: string) {
  await act(async () => button(label).click())
}

const followUp = () => [...host.querySelectorAll<HTMLButtonElement>('[data-tx-confirm] > button')].find(item => ['Try again', 'Continue'].includes(item.textContent ?? '') && !item.disabled)

/** Confirm (or cancel) the payment's review, as the payer does: the one confirmation. After an ended run, Try again opens it. */
async function confirmReview(confirmed = true) {
  await waitUntil(() => wallet.openReviews > 0 || !!followUp())
  if (!wallet.openReviews && followUp()) await act(async () => followUp()!.click())
  await waitUntil(() => wallet.openReviews > 0)
  if (wallet.openReviews) await act(async () => wallet.answerReview(confirmed))
}

/**
 * Review a payment of `amount` as Alice: the sequence dialog opens on its
 * frozen actions. Proposals stay with the Safe for the page, so each Safe test
 * pays its own amount.
 */
async function reviewPayment(amount = '1', payDisclosure?: string) {
  await enterAmount(amount, payDisclosure)
  if (payDisclosure) expect(host.textContent).not.toContain(payDisclosure)
  await click('Pay')
  await waitUntil(() => !!host.querySelector('[data-tx-confirm]'))
  expect(host.querySelector('[data-tx-confirm]')).not.toBeNull()
}

/** Type `amount` as Alice and wait for its quote: Pay is ready. */
async function enterAmount(amount = '1', payDisclosure?: string) {
  await act(async () =>
    root.render(<PayPanel chainId={1} projectId={42} projectName="Project" isRevnet={false} chains={[[1, 42]]} payDisclosure={payDisclosure} />),
  )
  await typeAmount(amount)
  // The panel debounces the amount for 400 ms before it previews and quotes.
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 450))
  })
  // The real prepareUserPay query settles a tick later.
  await waitUntil(() => button('Pay', false)?.disabled === false)
}

/**
 * The SDK follower lost Safe's service for every proposal it follows: the hold takes each as unproven, with its exit,
 * and the page reads it again as it regains focus.
 */
async function loseService() {
  const { writeHolds } = await import('@/lib/write-holds')
  for (const { handle, record } of writeHolds.list({ account: ALICE, chainId: 1 })) {
    if (record.hash) await handle.onUnproven(wallet.client as never, record.hash)
  }
  await act(async () => { window.dispatchEvent(new Event('focus')) })
}

const dialogError = () => host.querySelector('[data-error]')?.textContent
const dialogStatus = () => host.querySelector('[data-status]')?.textContent

describe('a payment reviewed for one account', () => {
  it('wallet-action:pay-a-project never pays from an account switched to before confirming', async () => {
    await reviewPayment()
    await act(async () => wallet.connect(BOB))
    await confirmReview()
    await waitUntil(() => !!dialogError() || wallet.writeContract.mock.calls.length > 0)

    expect(wallet.writeContract).not.toHaveBeenCalled()
    expect(wallet.requestReview).not.toHaveBeenCalled()
    expect(dialogError()).toBe(CHANGED)
  })

  it('wallet-action:approve-an-erc-20 never approves from an account switched to before confirming', async () => {
    m.token = 'erc20'
    await reviewPayment()
    await act(async () => wallet.connect(BOB))
    await confirmReview()
    await waitUntil(() => !!dialogError() || wallet.writeContract.mock.calls.length > 0)

    expect(wallet.writeContract).not.toHaveBeenCalled()
    expect(wallet.requestReview).not.toHaveBeenCalled()
    expect(dialogError()).toBe(CHANGED)
  })

  it('stops after an approval when the account switches before the payment, and says why', async () => {
    m.token = 'erc20'
    await reviewPayment()
    await confirmReview()
    await waitUntil(() => wallet.awaits(sentHash(1)))
    // Alice's approval reached her wallet and is confirming.
    expect(wallet.writes()).toEqual([{ functionName: 'approve', account: ALICE }])

    await act(async () => wallet.connect(BOB))
    await act(async () => wallet.confirm(sentHash(1)))
    await waitUntil(() => dialogError() === CHANGED)

    expect(wallet.writes()).toEqual([{ functionName: 'approve', account: ALICE }])
    expect(dialogError()).toBe(CHANGED)
  })

  it('moves the project notice from the form into the payment review, first and emphasized', async () => {
    const notice = 'Project terms.\n\nContact the project after paying.'
    await reviewPayment('1', notice)
    await waitUntil(() => wallet.openReviews > 0)
    const [model] = wallet.requestReview.mock.calls[0] as unknown as [{ context: { label: string; value: string; strong?: boolean }[] }]
    expect(model.context).toContainEqual({ label: 'Project notice', value: notice, notice: true })
    expect(model.context[0]).toMatchObject({ label: 'Send', strong: true })
    expect(wallet.writeContract).not.toHaveBeenCalled()
  })

  it.each(['native', 'erc20'] as const)('clears progress when the %s wallet review is cancelled', async token => {
    m.token = token
    await reviewPayment()
    await waitUntil(() => wallet.openReviews === 1)
    expect(host.querySelector('[data-status]')?.textContent).toBe('Review the payment.')
    await confirmReview(false)
    await waitUntil(() => !!host.querySelector('[data-error]')?.textContent?.includes('cancelled'))
    expect(host.querySelector('[data-status]')?.textContent).toBe('')
    expect(wallet.writeContract).not.toHaveBeenCalled()
  })

  it("pays from the account that reviewed it, as its beneficiary, with prepareUserPay's metadata and minimum", async () => {
    await reviewPayment()
    await confirmReview()
    await waitUntil(() => wallet.writeContract.mock.calls.length > 0)

    expect(wallet.writes()).toEqual([{ functionName: 'pay', account: ALICE }])
    const [request] = wallet.writeContract.mock.calls[0] as unknown as [{ args: readonly unknown[] }]
    expect(request.args[3]).toBe(ALICE)
    expect(request.args[4]).toBe(PREPARED.minReturnedTokens)
    expect(request.args[6]).toBe(PREPARED.metadata)
  })
})

async function typeAmount(amount: string) {
  const input = host.querySelector<HTMLInputElement>('input[aria-label="Amount"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, amount)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const setSelect = async (label: string, value: string) => {
  const select = host.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, value)
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
}
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 450)) })
const renderPanel = () => act(async () =>
  root.render(<PayPanel chainId={1} projectId={42} projectName="Project" isRevnet={false} chains={[[1, 42]]} />))
const preparedArgs = (call: number) => (vi.mocked(m.prepareUserPay).mock.calls[call] as unknown[])[1] as Record<string, unknown>

describe('a payment prepareUserPay prepares', () => {
  it('prepares the typed amount at the terminal entry for the payer', async () => {
    await reviewPayment('1')
    expect(preparedArgs(0)).toMatchObject({ chainId: 1, terminal: TERMINAL, projectId: 42n, token: NATIVE, amount: 10n ** 18n, beneficiary: ALICE, tiers: undefined })
  })

  it('approves the terminal entry for exactly the amount', async () => {
    m.token = 'erc20'
    await reviewPayment('7')
    await confirmReview()
    await waitUntil(() => wallet.writeContract.mock.calls.length > 0 || !!dialogError())
    const [request] = wallet.writeContract.mock.calls[0] as unknown as [{ functionName: string; address: Address; args: readonly unknown[] }]
    expect(request.functionName).toBe('approve')
    expect(request.address).toBe(USDC)
    expect(request.args).toEqual([TERMINAL, 7_000_000n])
  })

  it('blocks paying while the preparation is pending', async () => {
    m.prepareUserPay = vi.fn(() => new Promise(() => {}))
    await renderPanel()
    await typeAmount('1')
    await settle()
    expect(m.prepareUserPay).toHaveBeenCalled()
    expect(button('Pay').disabled).toBe(true)
  })

  it('blocks paying when the preparation fails, and offers a retry', async () => {
    m.prepareUserPay = vi.fn(async () => { throw new Error('hookOf unreadable') })
    await renderPanel()
    await typeAmount('1')
    await waitUntil(() => host.textContent?.includes('Try again') ?? false)
    expect(button('Pay').disabled).toBe(true)
    await click('Try again')
    await waitUntil(() => vi.mocked(m.prepareUserPay).mock.calls.length > 1)
    expect(vi.mocked(m.prepareUserPay).mock.calls.length).toBeGreaterThan(1)
    expect(wallet.writeContract).not.toHaveBeenCalled()
  })

  it('shows a failed swap quote as one line with Retry, and never pays on it', async () => {
    m.prepareUserPay = vi.fn(async () => { throw new PaySwapQuoteFailedError(new Error('quoter unreadable')) })
    await renderPanel()
    await typeAmount('1')
    await waitUntil(() => host.textContent?.includes(PAY_SWAP_QUOTE_FAILED_MESSAGE) ?? false)
    const line = [...host.querySelectorAll('p')].find(p => p.textContent?.includes(PAY_SWAP_QUOTE_FAILED_MESSAGE))
    expect(line?.textContent).toBe(`${PAY_SWAP_QUOTE_FAILED_MESSAGE} Try again`)
    expect(host.textContent).not.toContain("Couldn't verify what this payment returns")
    expect(button('Pay').disabled).toBe(true)
    await click('Try again')
    await waitUntil(() => vi.mocked(m.prepareUserPay).mock.calls.length > 1)
    expect(wallet.writeContract).not.toHaveBeenCalled()
  })

  it('pays the amount typed now, not the one prepared before it changed', async () => {
    let release!: (value: unknown) => void
    m.prepareUserPay = vi.fn(async (_client: unknown, args: { amount: bigint }) =>
      args.amount === 10n ** 18n ? new Promise(resolve => { release = resolve }) : PREPARED) as never
    await renderPanel()
    await typeAmount('100')
    await waitUntil(() => button('Pay', false)?.disabled === false)
    expect(button('Pay').disabled).toBe(false)
    // Changed and clicked inside the debounce: nothing opens until 1 ETH is prepared.
    await typeAmount('1')
    await click('Pay')
    await waitUntil(() => vi.mocked(m.prepareUserPay).mock.calls.length > 1)
    expect(host.querySelector('[data-tx-confirm]')).toBeNull()
    await act(async () => release(PREPARED))
    await waitUntil(() => !!host.querySelector('[data-tx-confirm]'))
    await confirmReview()
    await waitUntil(() => wallet.writeContract.mock.calls.length > 0)
    const [request] = wallet.writeContract.mock.calls[0] as unknown as [{ args: readonly unknown[]; value: bigint }]
    expect(request.args[2]).toBe(10n ** 18n)
    expect(request.value).toBe(10n ** 18n)
  })
})

const TERMINAL_2 = '0x6666666666666666666666666666666666666666' as Address
const OTHER_METADATA = `0x${'cd'.repeat(32)}` as `0x${string}`
const surfaceWith = (patch: Record<string, unknown>) => ({
  data: { contexts: [contextFor('native')], rulesetStart: 0, pausePay: false, terminals: [TERMINAL], unknown: [], ...patch },
  isError: false,
})
async function confirmAndSend() {
  await click('Pay')
  await waitUntil(() => !!host.querySelector('[data-tx-confirm]'))
  await confirmReview()
  await waitUntil(() => wallet.writeContract.mock.calls.length > 0)
  return (wallet.writeContract.mock.calls[0] as unknown as [{ address: Address; args: readonly unknown[] }])[0]
}

describe('a form that changes while its payment is prepared', () => {
  const blockers: [string, () => void][] = [
    ['payments pause', () => { m.queries.paySurface = surfaceWith({ pausePay: true }) }],
    ['the accepted tokens become unreadable', () => { m.queries.paySurface = { ...surfaceWith({}), isError: true } }],
  ]
  for (const [name, block] of blockers) {
    it(`opens no review once ${name} during a queued preparation`, async () => {
      let release!: (value: unknown) => void
      m.prepareUserPay = vi.fn(async (_client: unknown, args: { amount: bigint }) =>
        args.amount === 10n ** 18n ? new Promise(resolve => { release = resolve }) : PREPARED) as never
      await renderPanel()
      await typeAmount('100')
      await waitUntil(() => button('Pay', false)?.disabled === false)
      await typeAmount('1')
      await click('Pay')
      await waitUntil(() => vi.mocked(m.prepareUserPay).mock.calls.length > 1)
      block()
      await renderPanel()
      await act(async () => release(PREPARED))
      await settle()
      expect(host.querySelector('[data-tx-confirm]')).toBeNull()
      expect(button('Pay').disabled).toBe(true)
      expect(wallet.writeContract).not.toHaveBeenCalled()
    })
  }

  it('requires a new selection and amount when the terminal entry changes', async () => {
    m.prepareUserPay = vi.fn(async (_client: unknown, args: { terminal: Address }) =>
      args.terminal === TERMINAL_2 ? { ...PREPARED, metadata: OTHER_METADATA, minReturnedTokens: 5n } : PREPARED) as never
    await renderPanel()
    await typeAmount('1')
    await waitUntil(() => button('Pay', false)?.disabled === false)
    m.queries.paySurface = surfaceWith({ contexts: [{ ...contextFor('native'), terminal: TERMINAL_2 }], terminals: [TERMINAL, TERMINAL_2] })
    await renderPanel()
    expect(host.querySelector<HTMLInputElement>('input[aria-label="Amount"]')!.disabled).toBe(true)
    expect(button('Pay').disabled).toBe(true)
    await setSelect('Payment token', '0')
    await typeAmount('1')
    await waitUntil(() => vi.mocked(m.prepareUserPay).mock.calls.length > 1 && button('Pay', false)?.disabled === false)
    expect([preparedArgs(0).terminal, preparedArgs(1).terminal]).toEqual([TERMINAL, TERMINAL_2])
    const request = await confirmAndSend()
    expect(request.address).toBe(TERMINAL_2)
    expect(request.args[4]).toBe(5n)
    expect(request.args[6]).toBe(OTHER_METADATA)
  })

  it('quotes every listed entry for the token and pays the one the SDK picks', async () => {
    const [router] = knownPaymentRouterEntries(1)
    m.prepareBestUserPay = vi.fn(async () => ({ ...PREPARED, metadata: OTHER_METADATA, minReturnedTokens: 5n, terminal: router, type: 'router' }))
    m.queries.paySurface = surfaceWith({ terminals: [TERMINAL, router] })
    await renderPanel()
    await typeAmount('1')
    await waitUntil(() => button('Pay', false)?.disabled === false)
    expect(m.prepareUserPay).not.toHaveBeenCalled()
    expect((vi.mocked(m.prepareBestUserPay).mock.calls[0] as unknown[])[1]).toMatchObject({
      token: NATIVE, amount: 10n ** 18n,
      candidates: [{ terminal: TERMINAL, type: 'multi' }, { terminal: router, type: 'router' }],
    })
    const request = await confirmAndSend()
    expect(request.address).toBe(router)
    expect(request.args[4]).toBe(5n)
  })

  it('shows the signed issuance from an executable route even when the terminal preview is zero', async () => {
    const [router] = knownPaymentRouterEntries(1)
    const amount = 100n * 10n ** 18n
    m.symbol = 'GLAMSTERDAMNED'
    m.prepareBestUserPay = vi.fn(async () => ({ ...PREPARED, minimumBasis: 'issuance', terminal: router, type: 'router',
      preview: { beneficiaryTokenCount: 0n, reservedTokenCount: 0n }, simulatedTokenCount: amount, minReturnedTokens: amount }))
    m.queries.paySurface = surfaceWith({ terminals: [TERMINAL, router] })
    await renderPanel()
    await typeAmount('0.01')
    await vi.waitFor(() => expect(host.textContent).toContain('You get100 GLAMSTERDAMNED'))
    const request = await confirmAndSend()
    expect(request.args[4]).toBe(amount)
    expect(request.address).toBe(router)
  })

  it('refuses to pay when no listed entry can take the payment', async () => {
    const [router] = knownPaymentRouterEntries(1)
    m.queries.paySurface = surfaceWith({ terminals: [TERMINAL, router] })
    await renderPanel()
    await typeAmount('1')
    await waitUntil(() => host.textContent?.includes('Try again') ?? false)
    expect(button('Pay').disabled).toBe(true)
    expect(wallet.writeContract).not.toHaveBeenCalled()
  })

  it('blocks a cached preparation whose refresh fails, and pays the retried one', async () => {
    await renderPanel()
    await typeAmount('1')
    await waitUntil(() => button('Pay', false)?.disabled === false)
    m.prepareUserPay = vi.fn(async () => { throw new Error('hookOf unreadable') })
    await act(async () => { await prepareQueries.invalidateQueries().catch(() => {}) })
    await waitUntil(() => host.textContent?.includes('Try again') ?? false)
    expect(button('Pay').disabled).toBe(true)
    m.prepareUserPay = vi.fn(async () => ({ ...PREPARED, metadata: OTHER_METADATA, minReturnedTokens: 5n }))
    await click('Try again')
    await waitUntil(() => button('Pay', false)?.disabled === false)
    const request = await confirmAndSend()
    expect(request.args[4]).toBe(5n)
    expect(request.args[6]).toBe(OTHER_METADATA)
  })
})

describe('a reviewed payment whose form changes before the wallet', () => {
  const PAYMENT_CHANGED = 'This payment changed during review. Close it and pay again to review the new one.'
  const changes: [string, () => Promise<void>][] = [
    ['its preparation fails to refresh', async () => {
      // The failed preparation adds its own Try again beside any a read already shows.
      const offers = () => [...host.querySelectorAll('button')].filter(item => item.textContent === 'Try again').length
      const before = offers()
      m.prepareUserPay = vi.fn(async () => { throw new Error('hookOf unreadable') })
      await act(async () => { await prepareQueries.invalidateQueries().catch(() => {}) })
      await waitUntil(() => offers() > before)
    }],
    ['its terminal entry changes', async () => {
      m.queries.paySurface = surfaceWith({ contexts: [{ ...contextFor('native'), terminal: TERMINAL_2 }], terminals: [TERMINAL, TERMINAL_2] })
      await renderPanel()
      await waitUntil(() => vi.mocked(m.prepareUserPay).mock.calls.some(call => ((call as unknown[])[1] as { terminal: Address }).terminal === TERMINAL_2))
    }],
    ['its amount is edited', async () => {
      await typeAmount('2')
    }],
  ]
  const waits: [string, () => () => void, () => boolean][] = [
    // The review is open until the payer confirms it.
    ['review', () => () => wallet.answerReview(true), () => wallet.openReviews === 1],
    ['simulation', () => {
      // Core simulates at review and again before the wallet: both wait for the release.
      let finish!: () => void
      const released = new Promise<void>(resolve => { finish = resolve })
      wallet.client.simulateContract.mockImplementation(async request => { await released; return { request } })
      return () => finish()
    }, () => wallet.client.simulateContract.mock.calls.length > 0],
  ]
  it('still sends a preparation older than 30 seconds that nothing changed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    await reviewPayment('1')
    const release = waits[0][1]()
    await waitUntil(waits[0][2])
    vi.setSystemTime(Date.now() + 5 * 60_000)
    await renderPanel()
    await act(async () => release())
    await waitUntil(() => wallet.writeContract.mock.calls.length > 0 || !!dialogError())
    expect(dialogError()).toBe('')
    expect(wallet.writes()).toEqual([{ functionName: 'pay', account: ALICE }])
    vi.useRealTimers()
  })

  it('says a wallet cancel with nothing changed is a cancel', async () => {
    await reviewPayment('1')
    await confirmReview(false)
    await waitUntil(() => !!dialogError())
    expect(dialogError()).toBe(REVIEW_CLOSED_LINE)
    expect(wallet.writeContract).not.toHaveBeenCalled()
  })

  for (const [wait, hold, held] of waits) {
    for (const [name, change] of changes) {
      it(`sends nothing when ${name} during ${wait}`, async () => {
        await reviewPayment('1')
        const release = hold()
        if (wait !== 'review') await confirmReview()
        await waitUntil(held)
        expect(held()).toBe(true)
        await change()
        await act(async () => release())
        await waitUntil(() => !!dialogError() || wallet.writeContract.mock.calls.length > 0)
        expect(wallet.writeContract).not.toHaveBeenCalled()
        expect(dialogError()).toBe(PAYMENT_CHANGED)
      })
    }
  }
})

describe('a payment whose receipt watch gives up', () => {
  it("shows the hold's line on the panel, and a second pay sends nothing until the payment settles", async () => {
    await reviewPayment()
    await confirmReview()
    await waitUntil(() => host.textContent?.includes('Confirming your transaction.') ?? false)
    // The watch times out and core's receipt polls find nothing either.
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] })
    wallet.giveUp()
    await act(async () => { await vi.advanceTimersByTimeAsync(200_000) })
    vi.useRealTimers()
    vi.useFakeTimers({ toFake: ['Date'] })
    // Minutes later the wallet still holds it: the SDK says so, read again as the page regains focus.
    vi.setSystemTime(Date.now() + 3 * 60_000)
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    await waitUntil(() => host.textContent?.includes('Still pending in your wallet. Speed it up or cancel it there.') ?? false)
    expect(wallet.writes()).toEqual([{ functionName: 'pay', account: ALICE }])
    await click('Close review')
    expect(host.textContent).toContain('Still pending in your wallet. Speed it up or cancel it there.')
    // Held, the panel offers no second payment until it settles.
    expect(button('Pay').disabled).toBe(true)
    await click('Pay')
    expect(host.querySelector('[data-tx-confirm]')).toBeNull()
    expect(wallet.writes()).toEqual([{ functionName: 'pay', account: ALICE }])
    vi.useRealTimers()
  })
})

function receiptEvent(abi: Abi, name: string, address: Address, args: Record<string, unknown>) {
  const event = abi.find(entry => entry.type === 'event' && entry.name === name)
  if (!event || event.type !== 'event') throw new Error(name)
  const fields = event.inputs.filter(input => !input.indexed)
  return { address, topics: encodeEventTopics({ abi: [event], eventName: name, args }),
    data: encodeAbiParameters(fields, fields.map(field => args[field.name!])) }
}

describe('the confirmed project payment receipt', () => {
  const receipt = () => host.querySelector('[aria-label="Payment receipt"]')
  const terminal = jbV6ContractAddress[JBCoreContracts.JBMultiTerminal][1]

  it('keeps the reviewed project and reports the actual received amounts from the terminal', async () => {
    m.token = 'erc20'
    m.queries.paySurface = surfaceWith({ contexts: [{ ...contextFor('erc20'), terminal }], terminals: [terminal] })
    m.queries.payAuthorization = { data: { kind: 'none' } }
    await reviewPayment('20')
    await confirmReview()
    await waitUntil(() => wallet.awaits(sentHash(1)))
    expect(receipt()).toBeNull()
    expect(host.querySelector('[data-receipt-pending]')).toBeTruthy()
    expect(host.querySelector('[data-tx-confirm] h2')?.textContent).toBe('Confirming payment')
    expect(host.textContent).not.toContain('Share')
    await act(async () => root.render(<PayPanel chainId={1} projectId={42} projectName="Changed during confirmation" isRevnet={false} chains={[[1, 42]]} />))
    const args = { rulesetId: 2n, rulesetCycleNumber: 1n, projectId: 42n, payer: ALICE,
      beneficiary: ALICE, amount: 19_000_000n, newlyIssuedTokenCount: 33n * 10n ** 18n, memo: '', metadata: '0x' as const, caller: ALICE }
    await act(async () => {
      wallet.confirm(sentHash(1))
      const mined = await wallet.client.getTransactionReceipt({ hash: sentHash(1) })
      Object.assign(mined, { logs: [receiptEvent(jbMultiTerminalAbi, 'Pay', terminal, args)] })
    })
    await waitUntil(() => !!receipt())
    expect(receipt()?.textContent).toContain('Share')
    expect(receipt()?.textContent).toContain('You supported Project')
    expect(receipt()?.textContent).toContain('Project received 19 USDC')
    expect(receipt()?.textContent).toContain('33 TKN')
    expect(receipt()?.textContent).not.toContain('20 USDC')
    expect(receipt()?.textContent).not.toContain('700 TKN')
    expect(receipt()?.querySelector('a')?.href).toContain(sentHash(1))
    expect(wallet.writes().map(write => write.functionName)).toEqual(['pay'])
  })

  it.each([false, true])('shows only the confirmed router destination amount when the destination is identified (%s)', async hasDestination => {
    const [router] = knownPaymentRouterEntries(1)
    m.queries.paySurface = surfaceWith({ contexts: [{ ...contextFor('native'), terminal: router, viaRouter: true }], terminals: [router] })
    await reviewPayment('7')
    await confirmReview()
    await waitUntil(() => wallet.awaits(sentHash(1)))
    await act(async () => {
      wallet.confirm(sentHash(1))
      if (!hasDestination) return
      const payment = { rulesetId: 2n, projectId: 42n, payer: router, beneficiary: ALICE, newlyIssuedTokenCount: 0n }
      const amount = { token: USDC, value: 312n, decimals: 2, currency: 1 }
      const mined = await wallet.client.getTransactionReceipt({ hash: sentHash(1) })
      Object.assign(mined, { logs: [
        receiptEvent(jbMultiTerminalAbi, 'Pay', terminal, { ...payment, caller: router, rulesetCycleNumber: 1n, amount: amount.value, memo: '', metadata: '0x' }),
        receiptEvent(jbMultiTerminalAbi, 'HookAfterRecordPay', terminal, { hook: BOB, caller: router, specificationAmount: 0n,
          context: { ...payment, amount, forwardedAmount: amount, weight: 1n, hookMetadata: '0x', payerMetadata: '0x' } }),
      ] })
    })
    await waitUntil(() => !!receipt())
    expect(receipt()).not.toBeNull()
    if (hasDestination) expect(receipt()?.textContent).toContain('Project received 3.12 0x4444…4444')
    expect(receipt()?.textContent).not.toContain('7 ETH')
    expect(receipt()?.textContent).not.toContain('Tokens received')
  })

  it('shows a Safe receipt only after the execution hash is authenticated', async () => {
    m.safe = true
    m.queries.paySurface = surfaceWith({ contexts: [{ ...contextFor('native'), terminal }], terminals: [terminal] })
    await reviewPayment('3')
    await confirmReview()
    await waitUntil(() => !!button('Done', false))
    expect(host.querySelector('[data-receipt-pending]')).toBeNull()
    await click('Done')
    expect(receipt()).toBeNull()
    const { writeHolds } = await import('@/lib/write-holds')
    const proposal = sentHash(1)
    const execution = sentHash(200)
    const held = writeHolds.list({ account: ALICE, chainId: 1 }).find(({ record }) => record.hash === proposal)!
    const readTransaction = wallet.client.getTransaction.getMockImplementation()!
    await wallet.client.getTransaction.withImplementation(async args => {
      const transaction = await readTransaction(args)
      if (args.hash !== execution) return transaction
      const call = held.record.call
      return { ...transaction, input: encodeFunctionData({ abi: SAFE_EXEC_ABI, functionName: 'execTransaction',
        args: [call.to, BigInt(call.value), call.data, 0, 0n, 0n, 0n, zeroAddress, zeroAddress, '0x'] }) }
    }, async () => {
      await act(async () => {
        wallet.confirm(execution)
        const mined = await wallet.client.getTransactionReceipt({ hash: execution })
        const { blockHash, blockNumber, transactionIndex, transactionHash } = mined
        Object.assign(mined, { to: ALICE, logs: [{ address: ALICE, blockHash, blockNumber, transactionHash, transactionIndex, logIndex: 0, removed: false,
          topics: [toEventSelector('ExecutionSuccess(bytes32,uint256)'), proposal], data: encodeAbiParameters([{ type: 'uint256' }], [0n]) }] })
        await held.handle.onExecuted(wallet.client as never, execution)
        window.dispatchEvent(new Event('focus'))
      })
      await waitUntil(() => !!receipt())
    })
    expect(receipt()?.textContent).toContain('3 ETH')
    expect(receipt()?.querySelector('a')?.href).toContain(execution)
    expect(wallet.writes()).toEqual([{ functionName: 'pay', account: ALICE }])
  })
})

describe('a held payment closed while it is followed', () => {
  it('shows the payment once it confirms, and never offers it again as a new one: one send', async () => {
    await reviewPayment()
    await confirmReview()
    await waitUntil(() => host.textContent?.includes('Confirming your transaction.') ?? false)
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] })
    wallet.giveUp()
    await act(async () => { await vi.advanceTimersByTimeAsync(200_000) })
    vi.useRealTimers()
    await click('Close review')
    // The payment lands after the confirm closed; the hold's follower sees it as the page regains focus.
    await act(async () => wallet.confirm(sentHash(1)))
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    // The panel shows the payment's result instead of offering it again as a new one.
    await waitUntil(() => host.textContent?.includes('Payment confirmed') ?? false)
    expect(host.textContent).toContain('Payment confirmed')
    expect(button('Pay', false)).toBeUndefined()
    expect(wallet.writes()).toEqual([{ functionName: 'pay', account: ALICE }])
  })
})

describe('an approval whose receipt watch gives up', () => {
  it('counts the approval once it confirms later, and pays without approving again', async () => {
    m.token = 'erc20'
    await reviewPayment()
    await confirmReview()
    await waitUntil(() => host.textContent?.includes('Confirming your transaction.') ?? false)
    expect(host.querySelectorAll('[data-receipt-pending]')).toHaveLength(1)
    expect(host.querySelector('[data-tx-confirm] h2')?.textContent).toBe('Confirm payment')
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] })
    wallet.giveUp()
    await act(async () => { await vi.advanceTimersByTimeAsync(200_000) })
    vi.useRealTimers()
    expect(wallet.writes()).toEqual([{ functionName: 'approve', account: ALICE }])
    expect(host.querySelector('[aria-label="Payment receipt"]')).toBeNull()
    // The approval lands after the watch ended; the hold's follower sees it as the page regains focus.
    await act(async () => wallet.confirm(sentHash(1)))
    m.queries.payAuthorization = { data: { kind: 'none' }, refetch: vi.fn(async () => ({ data: { kind: 'none' } })) }
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(host.querySelector('[aria-label="Payment receipt"]')).toBeNull()
    // Trying again reads the allowance the approval set, and reviews only the payment.
    await confirmReview()
    await waitUntil(() => wallet.writes().length === 2)
    expect(wallet.writes()).toEqual([{ functionName: 'approve', account: ALICE }, { functionName: 'pay', account: ALICE }])
  })
})

describe('a payment sequence the page reloads in the middle of', () => {
  /** The page reloads: a fresh panel, with nothing of the last one but what was saved. */
  async function reload() {
    await act(async () => root.unmount())
    root = createRoot(host)
  }

  it('sends only the payment after a reload with the approval confirmed', async () => {
    m.token = 'erc20'
    await reviewPayment()
    await confirmReview()
    await waitUntil(() => wallet.awaits(sentHash(1)))
    // The payer rejects the payment in the wallet once the approval confirms.
    wallet.writeContract.mockRejectedValueOnce(Object.assign(new Error('User rejected the request.'), { code: 4001 }))
    await act(async () => wallet.confirm(sentHash(1)))
    await waitUntil(() => wallet.writeContract.mock.calls.length === 2)
    await reload()
    m.queries.payAuthorization = { data: { kind: 'none' }, refetch: vi.fn(async () => ({ data: { kind: 'none' } })) }

    await reviewPayment()
    await confirmReview()
    await waitUntil(() => wallet.writeContract.mock.calls.length === 3)
    expect(wallet.writes().map(write => write.functionName)).toEqual(['approve', 'pay', 'pay'])
    expect(wallet.writes().filter(write => write.functionName === 'approve')).toHaveLength(1)
  })

  it('never pays twice: a payment that landed while away finishes on the saved sequence', async () => {
    m.token = 'erc20'
    const terminal = jbV6ContractAddress[JBCoreContracts.JBMultiTerminal][1]
    m.queries.paySurface = surfaceWith({ contexts: [{ ...contextFor('erc20'), terminal }], terminals: [terminal] })
    await reviewPayment()
    await confirmReview()
    await waitUntil(() => wallet.awaits(sentHash(1)))
    await act(async () => wallet.confirm(sentHash(1)))
    await waitUntil(() => wallet.awaits(sentHash(2)))
    // The page goes away while the payment confirms: its own wait ends without the receipt.
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] })
    wallet.giveUp()
    await act(async () => { await vi.advanceTimersByTimeAsync(200_000) })
    vi.useRealTimers()
    await reload()
    await act(async () => {
      wallet.confirm(sentHash(2))
      const mined = await wallet.client.getTransactionReceipt({ hash: sentHash(2) })
      Object.assign(mined, { logs: [receiptEvent(jbMultiTerminalAbi, 'Pay', terminal, { rulesetId: 2n, rulesetCycleNumber: 1n,
        projectId: 42n, payer: ALICE, beneficiary: ALICE, amount: 1_000_000n, newlyIssuedTokenCount: 0n, memo: '', metadata: '0x', caller: ALICE })] })
      window.dispatchEvent(new Event('focus'))
    })
    m.queries.payAuthorization = { data: { kind: 'none' }, refetch: vi.fn(async () => ({ data: { kind: 'none' } })) }

    await enterAmount('9')
    // The restored sequence offers its review again; the payer confirms it.
    if (!wallet.openReviews && button('Pay', false)?.disabled === false) await click('Pay')
    await confirmReview()
    await waitUntil(() => !!host.querySelector('[aria-label="Payment receipt"]'))
    const receipt = host.querySelector('[aria-label="Payment receipt"]')
    expect(receipt?.textContent).toContain('Payment confirmed')
    expect(receipt?.textContent).toContain('1 USDC paid on')
    expect(receipt?.textContent).not.toContain('9 USDC')
    expect(receipt?.querySelector('a')?.href).toContain(sentHash(2))
    expect(wallet.writes().map(write => write.functionName)).toEqual(['approve', 'pay'])
  })
})

describe('a held payment whose token the app switched', () => {
  it('refuses the same typed amount in the currency the app fell back to, before the wallet', async () => {
    m.safe = true
    await reviewPayment('7')
    await confirmReview()
    await waitUntil(() => [...host.querySelectorAll('button')].some(item => item.textContent === 'Done'))
    await click('Done')
    await loseService()
    const UNPROVEN = "This Safe transaction couldn't be confirmed here. Check your Safe, then send again."
    await waitUntil(() => host.textContent?.includes(UNPROVEN) ?? false)
    await click('Dismiss')
    // The ETH route went away. Choosing a new token must still honor the held payment.
    m.token = 'erc20'
    m.queries.payAuthorization = { data: { kind: 'none' }, refetch: vi.fn(async () => ({ data: { kind: 'none' } })) }
    await renderPanel()
    const choice = host.querySelector<HTMLSelectElement>('select[aria-label="Payment token"]')
    if (choice?.value === '') await setSelect('Payment token', '0')
    await reviewPayment('7')
    await confirmReview()
    await waitUntil(() => wallet.writeContract.mock.calls.length > 1 || (host.textContent?.includes(UNPROVEN) ?? false))
    expect(wallet.writes()).toEqual([{ functionName: 'pay', account: ALICE }])
  })
})

describe('a payment the last release left unresolved', () => {
  it('refuses the same payment under the new project key until its exit', async () => {
    // origin/main held this payment under its own key (token and typed amount), with its own calldata; the reply was lost.
    const { legacyPayKeys } = await import('@/lib/legacy-intents')
    const { writeHolds } = await import('@/lib/write-holds')
    const [oldKey] = legacyPayKeys({ mode: 'pay', chainId: 1, projectId: 42, amount: '1', token: NATIVE, cart: {}, checkoutReady: false, beneficiary: ALICE, memo: '' })
    const old = writeHolds.open({ chainId: 1, account: ALICE, safe: false, namespace: oldKey,
      call: { to: TERMINAL, data: '0x1234', value: 10n ** 18n } })
    await old.send(wallet.client as never, async gate => { await gate.beforeSend(); throw new Error('wallet transport disconnected') }).catch(() => null)
    await reviewPayment('1')
    await confirmReview()
    await waitUntil(() => wallet.writeContract.mock.calls.length > 0 || (host.textContent?.includes('I checked my wallet') ?? false))
    expect(wallet.writeContract).not.toHaveBeenCalled()
  })
})

describe('a checkout whose items change at the same total', () => {
  it('prepares again for the new items and pays with their metadata', async () => {
    m.realCart = true
    const tier = (id: number) => ({
      id, price: 10n ** 15n, discountPercent: 0, remaining: 5, initial: 10, unlimited: false,
      cantBuyWithCredits: false, name: `Hat ${id}`, description: null, image: null,
    })
    m.queries.nativeInventory = inventoryOf({ hook: USDC, idTarget: USDC, pricingCurrency: 61166, pricingDecimals: 18, tiers: [tier(1), tier(2)] })
    m.queries.payShopRoutes = { data: { [`${NATIVE.toLowerCase()}:false:${TERMINAL.toLowerCase()}`]: { supported: true, pricePerUnit: 10n ** 18n } }, isLoading: false }
    m.prepareUserPay = vi.fn(async (_client: unknown, args: { tiers?: { tierIdsToMint: bigint[] } }) =>
      args.tiers?.tierIdsToMint[0] === 2n ? { ...PREPARED, metadata: OTHER_METADATA } : PREPARED) as never
    const { ShopCartProvider, useShopCart } = await vi.importActual<typeof import('@/components/project/ShopCartProvider')>('@/components/project/ShopCartProvider')
    let cart!: ReturnType<typeof useShopCart>
    function Probe() {
      cart = useShopCart()
      return null
    }
    await act(async () => root.render(
      <ShopCartProvider chainId={1}>
        <Probe />
        <PayPanel chainId={1} projectId={42} projectName="Project" isRevnet={false} chains={[[1, 42]]} />
      </ShopCartProvider>,
    ))
    const tierCalls = () => vi.mocked(m.prepareUserPay).mock.calls
      .map(call => (call as unknown[])[1] as { amount: bigint; tiers?: { tierIdsToMint: bigint[] } })
      .filter(args => args.tiers && args.amount > 0n)
      .map(args => args.tiers!.tierIdsToMint)
    await act(async () => cart.setQuantity(1, 1, undefined, USDC))
    await waitUntil(() => tierCalls().length > 0 && button('Pay', false)?.disabled === false)
    await act(async () => { cart.setQuantity(1, 0); cart.setQuantity(2, 1, undefined, USDC) })
    await waitUntil(() => tierCalls().some(ids => ids[0] === 2n) && button('Pay', false)?.disabled === false)
    expect(tierCalls()[0]).toEqual([1n])
    expect(tierCalls().at(-1)).toEqual([2n])
    await click('Pay')
    await waitUntil(() => !!host.querySelector('[data-tx-confirm]'))
    // The review names what the payment buys.
    expect(host.querySelector('[data-tx-confirm]')!.textContent).toContain('1 Item #2')
    await confirmReview()
    await waitUntil(() => wallet.writeContract.mock.calls.length > 0)
    const [request] = wallet.writeContract.mock.calls[0] as unknown as [{ args: readonly unknown[] }]
    expect(request.args[2]).toBe(10n ** 15n)
    expect(request.args[6]).toBe(OTHER_METADATA)
  })

  describe('shop checkout on the pay card', () => {
    const hat = { id: 1, price: 10n ** 15n, discountPercent: 0, remaining: 5, initial: 10, unlimited: false,
      cantBuyWithCredits: false, name: 'Hat', description: null, image: null }
    async function withCart(routes: unknown, overview: boolean) {
      m.realCart = true
      m.queries.nativeInventory = inventoryOf({ hook: USDC, idTarget: USDC, pricingCurrency: 61166, pricingDecimals: 18, tiers: [hat] })
      m.queries.payShopRoutes = routes
      const { ShopCartProvider, useShopCart } = await vi.importActual<typeof import('@/components/project/ShopCartProvider')>('@/components/project/ShopCartProvider')
      let cart!: ReturnType<typeof useShopCart>
      function Probe() {
        cart = useShopCart()
        return null
      }
      await act(async () => root.render(
        <ShopCartProvider chainId={1}>
          <Probe />
          {overview && <main><OverviewTab chainId={1} projectId={42} isRevnet={false} chains={[[1, 42]]}
            authority={null} authorities={[]} suckerGroupId={null} severalTokens={false}
            description="" descriptionFallback={[]} socialLinks={[['Website', 'https://example.com']]} /></main>}
          <aside><PayPanel chainId={1} projectId={42} projectName="Project" isRevnet={false} chains={[[1, 42]]} /></aside>
        </ShopCartProvider>,
      ))
      return cart
    }
    const supported = { data: { [`${NATIVE.toLowerCase()}:false:${TERMINAL.toLowerCase()}`]: { supported: true, pricePerUnit: 10n ** 18n } }, isLoading: false }
    afterEach(() => { window.location.hash = '' })

    it('lists items above About and adds the selected item to the pay card', async () => {
      await withCart(supported, true)
      expect([...host.querySelectorAll('main h2')].map(node => node.textContent)).toEqual(['Shop', 'About'])
      expect(host.querySelector('aside [data-nft-checkout-tier]')).toBeNull()
      const item = host.querySelector<HTMLButtonElement>('main [data-nft-checkout-tier="1"] button')!
      await act(async () => item.click())
      expect(document.querySelectorAll('[aria-label^="Add one "]')).toHaveLength(1)
      expect(document.querySelectorAll('[aria-label^="Remove one "]')).toHaveLength(1)
      expect(document.querySelector<HTMLInputElement>('input[aria-label="Amount"]')?.value).toBe('0.001')
      expect(document.body.textContent).not.toContain('Amount due')
      expect(document.body.textContent).not.toContain('1 item')
      await click('See all')
      expect(window.location.hash).toBe('#shop')
    })

    it('keeps Overview browsable during a balance deposit and opens Pay at the item price on selection', async () => {
      await withCart(supported, true)
      await setSelect('Payment mode', 'addbalance')
      await typeAmount('12')
      const item = host.querySelector<HTMLButtonElement>('main [data-nft-checkout-tier="1"] button')!
      expect(item.disabled).toBe(false)
      await act(async () => item.click())
      expect(host.querySelector<HTMLSelectElement>('select[aria-label="Payment mode"]')!.value).toBe('pay')
      expect(host.querySelector<HTMLInputElement>('input[aria-label="Amount"]')!.value).toBe('0.001')
      expect(wallet.writeContract).not.toHaveBeenCalled()
    })

    it('keeps the checkout notice in the pay card when Overview is unmounted', async () => {
      const cart = await withCart({ data: {}, isLoading: false }, false)
      await act(async () => cart.setQuantity(1, 1, undefined, USDC))
      expect(document.querySelector('[data-nft-checkout-tier="1"]')).toBeNull()
      expect(document.body.textContent).not.toContain('See all')
      expect(document.body.textContent).toContain('No directly accepted payment token has a verified price feed')
    })

    it('ranks Community items on the Overview strip by net campaign contribution', async () => {
      m.queries.nativeInventory = inventoryOf({
        hook: USDC,
        idTarget: USDC,
        pricingCurrency: 61166,
        pricingDecimals: 18,
        tiers: [
          { id: 2, category: 0, price: 10n ** 15n, discountPercent: 0, splitPercent: 0, remaining: 5, initial: 10, cantBuyWithCredits: false },
          // Tier 9: 2 sold at 0.1 ETH with 50% poster split -> 0.1 ETH to campaign (#2).
          { id: 9, category: 100, price: 10n ** 17n, discountPercent: 0, splitPercent: 500_000_000, remaining: 8, initial: 10, cantBuyWithCredits: false },
          // Tier 12: 3 sold at 0.1 ETH with 0% poster split -> 0.3 ETH to campaign (#1).
          { id: 12, category: 100, price: 10n ** 17n, discountPercent: 0, splitPercent: 0, remaining: 7, initial: 10, cantBuyWithCredits: false },
        ],
      })
      m.realCart = true
      m.queries.payShopRoutes = supported
      const { ShopCartProvider } = await vi.importActual<typeof import('@/components/project/ShopCartProvider')>('@/components/project/ShopCartProvider')
      await act(async () => root.render(
        <ShopCartProvider chainId={1}>
          <main><OverviewTab chainId={1} projectId={42} isRevnet={false} chains={[[1, 42]]}
            authority={null} authorities={[]} suckerGroupId={null} severalTokens={false}
            description="" descriptionFallback={[]} socialLinks={[['Website', 'https://example.com']]} /></main>
          <aside><PayPanel chainId={1} projectId={42} projectName="Project" isRevnet={false} chains={[[1, 42]]} /></aside>
        </ShopCartProvider>,
      ))
      const cards = [...host.querySelectorAll<HTMLElement>('main [data-nft-checkout-tier]')]
      expect(host.querySelector('main h3')?.textContent).toBe('Community items')
      expect(cards.map(card => Number(card.dataset.nftCheckoutTier))).toEqual([2, 12, 9])
      expect(cards[0].textContent).not.toContain('#1')
      expect(cards[1].textContent).toMatch(/^#1/)
      expect(cards[2].textContent).toMatch(/^#2/)
    })
  })

  it('prepares again when the shop id target changes for the same items', async () => {
    m.realCart = true
    const tier = { id: 1, price: 10n ** 15n, discountPercent: 0, remaining: 5, initial: 10, unlimited: false,
      cantBuyWithCredits: false, name: 'Hat', description: null, image: null }
    const shopAt = (idTarget: Address) => inventoryOf({ hook: USDC, idTarget, pricingCurrency: 61166, pricingDecimals: 18, tiers: [tier] })
    m.queries.nativeInventory = shopAt(USDC)
    m.queries.payShopRoutes = { data: { [`${NATIVE.toLowerCase()}:false:${TERMINAL.toLowerCase()}`]: { supported: true, pricePerUnit: 10n ** 18n } }, isLoading: false }
    m.prepareUserPay = vi.fn(async (_client: unknown, args: { tiers?: { metadataIdTarget: Address } }) =>
      args.tiers?.metadataIdTarget === TERMINAL_2 ? { ...PREPARED, metadata: OTHER_METADATA } : PREPARED) as never
    const { ShopCartProvider, useShopCart } = await vi.importActual<typeof import('@/components/project/ShopCartProvider')>('@/components/project/ShopCartProvider')
    let cart!: ReturnType<typeof useShopCart>
    function Probe() {
      cart = useShopCart()
      return null
    }
    const render = () => act(async () => root.render(
      <ShopCartProvider chainId={1}>
        <Probe />
        <PayPanel chainId={1} projectId={42} projectName="Project" isRevnet={false} chains={[[1, 42]]} />
      </ShopCartProvider>,
    ))
    await render()
    await act(async () => cart.setQuantity(1, 1, undefined, USDC))
    await waitUntil(() => button('Pay', false)?.disabled === false)
    m.queries.nativeInventory = shopAt(TERMINAL_2)
    await render()
    const targets = () => vi.mocked(m.prepareUserPay).mock.calls
      .map(call => ((call as unknown[])[1] as { tiers?: { metadataIdTarget: Address } }).tiers?.metadataIdTarget)
    await waitUntil(() => targets().includes(TERMINAL_2) && button('Pay', false)?.disabled === false)
    const request = await confirmAndSend()
    expect(request.args[6]).toBe(OTHER_METADATA)
  })
})

describe('a checkout whose shop read fails', () => {
  const tier = { id: 1, price: 10n ** 15n, discountPercent: 0, remaining: 5, initial: 10, cantBuyWithCredits: false }
  const cartPanel = async () => {
    m.realCart = true
    const { ShopCartProvider, useShopCart } = await vi.importActual<typeof import('@/components/project/ShopCartProvider')>('@/components/project/ShopCartProvider')
    function AddOne() {
      const { setQuantity } = useShopCart()
      return <button type="button" onClick={() => setQuantity(1, 1, undefined, USDC)}>Add one</button>
    }
    await act(async () => root.render(
      <ShopCartProvider chainId={1}>
        <AddOne />
        <PayPanel chainId={1} projectId={42} projectName="Project" isRevnet={false} chains={[[1, 42]]} />
      </ShopCartProvider>,
    ))
    await act(async () => button('Add one').click())
  }

  it('says so with a retry, where it read Amount due 0 units', async () => {
    const refetch = vi.fn()
    m.queries.nativeInventory = { data: undefined, isSuccess: false, isError: true, refetch }
    await cartPanel()
    expect(host.textContent).not.toContain('0 units')
    expect(host.textContent).not.toContain('Amount due')
    expect(host.textContent).toContain("Couldn't read this project's shop.")
    await act(async () => button('Try again').click())
    expect(refetch).toHaveBeenCalled()
  })

  it('never overwrites a name the Shop tab gave an item with its placeholder', async () => {
    m.queries.nativeInventory = inventoryOf({ hook: USDC, idTarget: USDC, pricingCurrency: 61166, pricingDecimals: 18, tiers: [tier] })
    m.queries.payShopRoutes = { data: { [`${NATIVE.toLowerCase()}:false:${TERMINAL.toLowerCase()}`]: { supported: true, pricePerUnit: 10n ** 18n } }, isLoading: false }
    m.realCart = true
    const { ShopCartProvider, useShopCart } = await vi.importActual<typeof import('@/components/project/ShopCartProvider')>('@/components/project/ShopCartProvider')
    let items!: ReturnType<typeof useShopCart>['items']
    function AddNamed() {
      const cart = useShopCart()
      items = cart.items
      return <button type="button" onClick={() => cart.setQuantity(1, 1, { tierId: 1, name: 'Hat' }, USDC)}>Add named</button>
    }
    await act(async () => root.render(
      <ShopCartProvider chainId={1}>
        <AddNamed />
        <PayPanel chainId={1} projectId={42} projectName="Project" isRevnet={false} chains={[[1, 42]]} />
      </ShopCartProvider>,
    ))
    await act(async () => button('Add named').click())
    expect(items[1].name).toBe('Hat')
  })

  it('prices the cart from the one read the Shop tab shares', async () => {
    m.queries.nativeInventory = inventoryOf({ hook: USDC, idTarget: USDC, pricingCurrency: 61166, pricingDecimals: 18, tiers: [tier] })
    m.queries.payShopRoutes = { data: { [`${NATIVE.toLowerCase()}:false:${TERMINAL.toLowerCase()}`]: { supported: true, pricePerUnit: 10n ** 18n } }, isLoading: false }
    await cartPanel()
    expect(host.querySelector<HTMLInputElement>('input[aria-label="Amount"]')?.value).toBe('0.001')
    expect(host.textContent).not.toContain('units')
  })
})

describe('changing chain with items in the cart', () => {
  const tier = { id: 1, price: 10n ** 15n, discountPercent: 0, remaining: 5, initial: 10, cantBuyWithCredits: false }

  it('keeps each chain its own items and offers the way back', async () => {
    m.realCart = true
    m.resolveSuckers = async () => [{ peerChainId: 8453, projectId: 42n }]
    m.queries.nativeInventory = inventoryOf({ hook: USDC, idTarget: USDC, pricingCurrency: 61166, pricingDecimals: 18, tiers: [tier] })
    m.queries.payShopRoutes = { data: { [`${NATIVE.toLowerCase()}:false:${TERMINAL.toLowerCase()}`]: { supported: true, pricePerUnit: 10n ** 18n } }, isLoading: false }
    const { ShopCartProvider, useShopCart } = await vi.importActual<typeof import('@/components/project/ShopCartProvider')>('@/components/project/ShopCartProvider')
    function AddOne() {
      const { setQuantity, count } = useShopCart()
      return <button type="button" data-count={count} onClick={() => setQuantity(1, 1, undefined, USDC)}>Add one</button>
    }
    await act(async () => root.render(
      <ShopCartProvider chainId={1}>
        <AddOne />
        <PayPanel chainId={1} projectId={42} projectName="Project" isRevnet={false} chains={[[1, 42], [8453, 42]]} />
      </ShopCartProvider>,
    ))
    await act(async () => button('Add one').click())
    expect(host.querySelector('[aria-label^="Remove one "]')).not.toBeNull()
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Chain"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, '8453')
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    // Tier 1 on Base is not tier 1 on Ethereum: the item waits on its own chain.
    expect(host.querySelector('[aria-label^="Remove one "]')).toBeNull()
    expect(host.textContent).toContain('1 item in your Ethereum cart.')
    expect(button('Add one').dataset.count).toBe('1')
    await act(async () => button('Switch').click())
    expect(select.value).toBe('1')
    expect(host.querySelector('[aria-label^="Remove one "]')).not.toBeNull()
    expect(host.textContent).not.toContain('Ethereum cart')
  })
})

describe('the pay receipt', () => {
  const WEI_PER_DOLLAR = 448363759259978n
  const amountInput = () => host.querySelector<HTMLInputElement>('input[aria-label="Amount"]')!
  const quotedAmounts = () => vi.mocked(m.prepareUserPay).mock.calls.map(call => ((call as unknown[])[1] as { amount: bigint }).amount)

  it('shows the signed minimum before the note and action on a direct payment', async () => {
    m.prepareUserPay = vi.fn(async () => ({ ...PREPARED, minReturnedTokens: 135723699999999999999n, preview: { beneficiaryTokenCount: 10n ** 21n, reservedTokenCount: 5n * 10n ** 20n } }))
    m.queries.payTokensPerDollar = { data: WEI_PER_DOLLAR, isLoading: false }
    await enterAmount('1')
    const text = host.textContent!
    expect(text).toContain('You get at least135.7236 TKN')
    expect(text).not.toContain('You get about')
    expect(text).not.toContain('Other recipients get')
    expect(text).not.toContain('About $')
    const note = host.querySelector<HTMLInputElement>('input[aria-label="Note"]')!
    expect(note.placeholder).toBe('Add a public note')
    const follows = (a: Node, b: Node) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
    const receipt = [...host.querySelectorAll('p')].find(p => p.textContent === 'You get at least')!
    expect(follows(amountInput(), receipt)).toBe(true)
    expect(follows(receipt, note)).toBe(true)
    expect(follows(note, button('Pay'))).toBe(true)
  })

  it('shows a zero floor for a positive estimate and hides the old floor while requoting', async () => {
    m.prepareUserPay = vi.fn(async () => ({ ...PREPARED, minReturnedTokens: 0n }))
    await enterAmount('1')
    expect(host.textContent).toContain('You get at least0 TKN')
    await typeAmount('2')
    expect(host.textContent).not.toContain('0 TKN')
    expect(host.querySelector('[aria-label="Calculating token return"]')).not.toBeNull()
  })

  it('shows the input value in dollars only while a currency-converting router quote is current', async () => {
    const [router] = knownPaymentRouterEntries(1)
    m.queries.paySurface = surfaceWith({
      contexts: [{ ...contextFor('native'), terminal: router, viaRouter: true }, contextFor('erc20')],
      terminals: [router, TERMINAL],
    })
    m.queries.payTokensPerDollar = { data: WEI_PER_DOLLAR, isLoading: false }
    await enterAmount('1')
    expect(host.textContent).toContain('About $2,230.33')
    await typeAmount('2')
    expect(host.textContent).not.toContain('About $')
  })

  it('keeps the amount and token across a chain change, and quotes again', async () => {
    m.resolveSuckers = async () => [{ peerChainId: 8453, projectId: 42n }]
    m.queries.paySurface = { data: { contexts: [contextFor('erc20'), contextFor('native')], rulesetStart: 0, pausePay: false, terminals: [TERMINAL], unknown: [] }, isError: false }
    await act(async () => root.render(<PayPanel chainId={1} projectId={42} projectName="Project" isRevnet={false} chains={[[1, 42], [8453, 42]]} />))
    await setSelect('Payment token', '1')
    await typeAmount('0.5')
    await settle()
    await waitUntil(() => quotedAmounts().length > 0)
    const before = vi.mocked(m.prepareUserPay).mock.calls.length
    // Base lists the same tokens the other way round.
    m.queries.paySurface = { data: { contexts: [contextFor('native'), contextFor('erc20')], rulesetStart: 0, pausePay: false, terminals: [TERMINAL], unknown: [] }, isError: false }
    await setSelect('Chain', '8453')
    await settle()
    expect(amountInput().value).toBe('0.5')
    const token = host.querySelector<HTMLSelectElement>('select[aria-label="Payment token"]')
    expect(token === null ? 'ETH' : token.selectedOptions[0].textContent).toBe('ETH')
    await waitUntil(() => vi.mocked(m.prepareUserPay).mock.calls.length > before)
    expect((vi.mocked(m.prepareUserPay).mock.calls.at(-1) as unknown[])[1]).toMatchObject({ chainId: 8453, amount: 5n * 10n ** 17n })
  })

  it('clears the amount and says why when the new chain does not take the token', async () => {
    m.resolveSuckers = async () => [{ peerChainId: 8453, projectId: 42n }]
    m.queries.paySurface = { data: { contexts: [contextFor('erc20'), contextFor('native')], rulesetStart: 0, pausePay: false, terminals: [TERMINAL], unknown: [] }, isError: false }
    await act(async () => root.render(<PayPanel chainId={1} projectId={42} projectName="Project" isRevnet={false} chains={[[1, 42], [8453, 42]]} />))
    await typeAmount('25')
    m.queries.paySurface = { data: { contexts: [contextFor('native')], rulesetStart: 0, pausePay: false, terminals: [TERMINAL], unknown: [] }, isError: false }
    await setSelect('Chain', '8453')
    await settle()
    // 25 USDC must never become 25 ETH, even if ETH is the only available choice.
    expect(amountInput().value).toBe('')
    expect(amountInput().disabled).toBe(true)
    expect(button('Pay').disabled).toBe(true)
    expect(host.textContent).toContain("The USDC you picked isn't offered the same way on Base.")
  })

  it('never carries an amount to a token that only shares the ticker', async () => {
    m.resolveSuckers = async () => [{ peerChainId: 8453, projectId: 42n }]
    m.queries.paySurface = { data: { contexts: [contextFor('erc20'), contextFor('native')], rulesetStart: 0, pausePay: false, terminals: [TERMINAL], unknown: [] }, isError: false }
    await act(async () => root.render(<PayPanel chainId={1} projectId={42} projectName="Project" isRevnet={false} chains={[[1, 42], [8453, 42]]} />))
    await typeAmount('25')
    // Base lists another contract that also calls itself USDC.
    m.queries.paySurface = { data: { contexts: [{ ...contextFor('erc20'), token: '0x6666666666666666666666666666666666666666' as Address }, contextFor('native')], rulesetStart: 0, pausePay: false, terminals: [TERMINAL], unknown: [] }, isError: false }
    await setSelect('Chain', '8453')
    await settle()
    expect(amountInput().value).toBe('')
    expect(host.textContent).toContain("The USDC you picked isn't offered the same way on Base.")
  })

})

describe('a checkout whose items are all gone', () => {
  it('just pays, under the same project key, once the cart is emptied', async () => {
    m.realCart = true
    const tier = (remaining: number) => ({
      id: 1, price: 10n ** 15n, discountPercent: 0, remaining, initial: 10, unlimited: false,
      cantBuyWithCredits: false, name: 'Hat', description: null, image: null,
    })
    const shopWith = (remaining: number) => inventoryOf({ hook: USDC, idTarget: USDC, pricingCurrency: 61166, pricingDecimals: 18, tiers: [tier(remaining)] })
    m.queries.nativeInventory = shopWith(5)
    m.queries.payShopRoutes = { data: { [`${NATIVE.toLowerCase()}:false:${TERMINAL.toLowerCase()}`]: { supported: true, pricePerUnit: 10n ** 18n } }, isLoading: false }
    const { ShopCartProvider, useShopCart } = await vi.importActual<typeof import('@/components/project/ShopCartProvider')>('@/components/project/ShopCartProvider')
    let cart!: ReturnType<typeof useShopCart>
    function Probe() {
      cart = useShopCart()
      return null
    }
    const panel = () => (
      <ShopCartProvider chainId={1}>
        <Probe />
        <PayPanel chainId={1} projectId={42} projectName="Project" isRevnet={false} chains={[[1, 42]]} />
      </ShopCartProvider>
    )
    await act(async () => root.render(panel()))
    await act(async () => cart.setQuantity(1, 2, undefined, USDC))
    // A checkout prepares with its tiers: the hook's id target and one id per item.
    const withTiers = () => vi.mocked(m.prepareUserPay).mock.calls.map(call => (call as unknown[])[1] as { tiers?: unknown }).find(args => args.tiers)
    await waitUntil(() => !!withTiers())
    expect(withTiers()).toMatchObject({ tiers: { metadataIdTarget: USDC, tierIdsToMint: [1n, 1n] } })
    // Every hat sold elsewhere: the cart is pruned, the choice kept. Then the shop stops resolving.
    m.queries.nativeInventory = shopWith(0)
    await act(async () => root.render(panel()))
    m.queries.nativeInventory = inventoryOf(null)
    m.queries.payShopRoutes = { data: undefined, isLoading: false }
    await act(async () => root.render(panel()))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 450)) })
    expect(cart.count).toBe(0)
    // The digits were the items' total: gone with them, so an item sold elsewhere never becomes a blind payment.
    expect(host.querySelector<HTMLInputElement>('input[aria-label="Amount"]')!.value).toBe('')
    // Nothing else blocks: a new amount pays as a plain payment, held by the project's one payment key.
    await typeAmount('1')
    await waitUntil(() => button('Pay', false)?.disabled === false)
  })
})

describe('a payment from a Safe', () => {
  /** Two pay panels for the same project, as when one is open beside another. */
  async function reviewInTwoPanels() {
    await act(async () =>
      root.render(
        <>
          {['first', 'second'].map(name => (
            <div key={name} data-panel={name}>
              <PayPanel chainId={1} projectId={42} projectName="Project" isRevnet={false} chains={[[1, 42]]} />
            </div>
          ))}
        </>,
      ),
    )
    for (const name of ['first', 'second']) {
      const input = panel(name).querySelector<HTMLInputElement>('input[aria-label="Amount"]')!
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '3')
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
    }
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 450))
    })
    await waitUntil(() => ['first', 'second'].every(name => panelButton(name, 'Pay')?.disabled === false))
  }
  const panel = (name: string) => host.querySelector<HTMLElement>(`[data-panel="${name}"]`)!
  const panelButton = (name: string, label: string) =>
    [...panel(name).querySelectorAll('button')].find(item => item.textContent === label)
  const clickIn = (name: string, label: string) => act(async () => panelButton(name, label)!.click())

  const AWAITING = 'Proposed to your Safe. Its other signers can approve it there.'
  /** The write hold's line for a proposal its follower couldn't prove. */
  const UNPROVEN = "This Safe transaction couldn't be confirmed here. Check your Safe, then send again."
  const EXIT = 'I checked my wallet'
  const panelSays = (line: string) => host.textContent?.includes(line) ?? false

  it("keeps a proposed payment's line on the panel after Done, and once it can't be proven shows the hold's line, where only the exit pays again", async () => {
    m.safe = true
    await reviewPayment('2')
    await confirmReview()
    await waitUntil(() => [...host.querySelectorAll('button')].some(item => item.textContent === 'Done'))
    expect(wallet.writes()).toEqual([{ functionName: 'pay', account: ALICE }])
    // The dialog says what the panel will.
    expect(dialogStatus()).toBe(AWAITING)

    await click('Done')
    expect(host.querySelector('[data-tx-confirm]')).toBeNull()
    // The signers decide: the payment stays held, with its line, and nothing to dismiss.
    await waitUntil(() => panelSays(AWAITING))
    expect(panelSays(AWAITING)).toBe(true)
    expect(button('Pay').disabled).toBe(true)
    expect([...host.querySelectorAll('button')].some(item => item.textContent === 'Dismiss')).toBe(false)

    // Safe's service is lost before its execution can be read: the hold's line and its exit.
    await loseService()
    await waitUntil(() => panelSays(UNPROVEN))
    expect(panelSays(UNPROVEN)).toBe(true)
    expect([...host.querySelectorAll('button')].some(item => item.textContent === EXIT)).toBe(true)

    // Dismissing frees the panel, but paying again proposes nothing: only after the exit does it.
    await click('Dismiss')
    expect(button('Pay').disabled).toBe(false)
    await click('Pay')
    await confirmReview()
    await waitUntil(() => panelSays(UNPROVEN))
    expect(wallet.writes()).toEqual([{ functionName: 'pay', account: ALICE }])
    await click(EXIT)
    await waitUntil(() => !panelSays(UNPROVEN))
    await click(button('Done', false) ? 'Done' : 'Close review')
    await click('Pay')
    await confirmReview()
    await waitUntil(() => wallet.writeContract.mock.calls.length > 1)
    expect(wallet.writes()).toEqual([{ functionName: 'pay', account: ALICE }, { functionName: 'pay', account: ALICE }])
  })

  it('frees a panel whose proposed payment another panel dismissed, by its own Dismiss', async () => {
    m.safe = true
    await reviewInTwoPanels()
    await clickIn('first', 'Pay')
    await confirmReview()
    await waitUntil(() => !!panelButton('first', 'Done'))
    await clickIn('first', 'Done')

    // The second panel's same payment is the first's proposal, never a second one.
    await clickIn('second', 'Pay')
    await confirmReview()
    await waitUntil(() => !!panelButton('second', 'Done'))
    expect(wallet.writes()).toEqual([{ functionName: 'pay', account: ALICE }])
    await loseService()
    await waitUntil(() => panel('second').textContent?.includes(UNPROVEN) ?? false)
    // Held with its exit, the review closes as it is.
    await clickIn('second', panelButton('second', 'Done') ? 'Done' : 'Close review')

    // Both panels show the hold's line, and dismissing frees a panel without proposing again.
    await waitUntil(() => !!panelButton('first', 'Dismiss'))
    expect(panel('first').textContent).toContain(UNPROVEN)
    await clickIn('first', 'Dismiss')
    expect(panelButton('first', 'Pay')!.disabled).toBe(false)
    expect(wallet.writes()).toEqual([{ functionName: 'pay', account: ALICE }])
  })

  it("proposes an ERC-20 payment's approval and payment as one batch, and keeps a batch that can't be proven held", async () => {
    m.safe = true
    m.token = 'erc20'
    await reviewPayment()
    await confirmReview()
    await waitUntil(() => [...host.querySelectorAll('button')].some(item => item.textContent === 'Done'))
    // One proposal for the Safe's signers, and no call of its own.
    expect(wallet.batches()).toEqual([['approve', 'pay']])
    expect(wallet.writes()).toEqual([])
    expect(dialogStatus()).toBe(AWAITING)
    // Safe's service is lost before the batch's execution can be read.
    await loseService()
    await waitUntil(() => panelSays(UNPROVEN))

    await click(button('Done', false) ? 'Done' : 'Close review')
    expect(host.querySelector('[data-tx-confirm]')).toBeNull()
    expect(button('Pay').disabled).toBe(false)

    // The write hold still holds the same batch: it is not proposed again.
    await click('Pay')
    await confirmReview()
    await waitUntil(() => panelSays(UNPROVEN))
    expect(wallet.batches()).toEqual([['approve', 'pay']])
    expect(wallet.writes()).toEqual([])

    // The batch is held under the payment's own key: any other payment to the project, an ETH one too, waits on it.
    const { writeHolds } = await import('@/lib/write-holds')
    const { payIntent } = await import('@bananapus/nana-sdk-core/review')
    const another = writeHolds.open({ chainId: 1, account: ALICE, safe: true,
      namespace: payIntent({ chainId: 1, project: 42, beneficiary: ALICE }),
      call: { to: TERMINAL, data: '0x1234', value: 10n ** 18n } })
    expect(another.peek().status).not.toBe('clear')
  })
})


describe('native market payment guard', () => {
  it('keeps the form with its action off while protocol identity loads, and uses cached success during refresh', async () => {
    m.queries.payNftProtocol = { data: undefined, isSuccess: false, isError: false }
    const panel = <PayPanel chainId={1} projectId={42} projectName="Project" isRevnet={false} chains={[[1, 42]]} />
    await act(async () => root.render(panel))
    expect(host.querySelector('[aria-label="Amount"]')).not.toBeNull()
    expect(host.textContent).not.toContain('NFT protocol')
    expect(host.textContent).not.toContain('payment details')
    expect(button('Pay').disabled).toBe(true)
    expect(wallet.writeContract).not.toHaveBeenCalled()
    m.queries.payNftProtocol = { data: null, isSuccess: true, isError: false, isFetching: true }
    await act(async () => root.render(<PayPanel chainId={1} projectId={42} projectName="Project" isRevnet={false} chains={[[1, 42]]} />))
    expect(host.querySelector('[aria-label="Amount"]')).not.toBeNull()
    expect(wallet.writeContract).not.toHaveBeenCalled()
  })

  it('allows ordinary payment after verified identity even when cosmetic full-shop reads fail', async () => {
    m.queries.nativeInventory = { data: null, isSuccess: false, isError: true }
    m.queries.payNftProtocol = { data: { protocol: 'jb721' }, isSuccess: true }
    await act(async () => { root.render(<PayPanel chainId={1} projectId={42} projectName="Project" isRevnet={false} chains={[[1, 42]]} />) })
    expect(host.querySelector('input[aria-label="Amount"]')).not.toBeNull()
  })

  it('keeps refusing payment when protocol identity cannot be verified, with one line and one Retry on the form', async () => {
    const refetch = vi.fn()
    m.queries.payNftProtocol = { data: null, isSuccess: false, isError: true, refetch }
    await act(async () => { root.render(<PayPanel chainId={1} projectId={42} projectName="Project" isRevnet={false} chains={[[1, 42]]} />) })
    expect(host.querySelector('input[aria-label="Amount"]')).not.toBeNull()
    expect(host.querySelector('select[aria-label="Chain"], [aria-label="Payment mode"]')).not.toBeNull()
    expect(host.textContent).toContain("Couldn't load this project's payment details.")
    expect(host.textContent).not.toContain('NFT protocol')
    expect(button('Pay').disabled).toBe(true)
    await act(async () => button('Try again').click())
    expect(refetch).toHaveBeenCalled()
    expect(wallet.writeContract).not.toHaveBeenCalled()
  })

  it('offers the same line for unreadable tokens, and hides the verdict while it reads again', async () => {
    const refetch = vi.fn()
    m.queries.paySurface = { data: undefined, isError: true, isFetching: false, refetch }
    await act(async () => { root.render(<PayPanel chainId={1} projectId={42} projectName="Project" isRevnet={false} chains={[[1, 42]]} />) })
    expect(host.textContent).toContain("Couldn't load this project's payment details.")
    expect(host.textContent).not.toContain('accepted tokens')
    expect(button('Pay').disabled).toBe(true)
    await act(async () => button('Try again').click())
    expect(refetch).toHaveBeenCalled()
    m.queries.paySurface = { data: undefined, isError: true, isFetching: true, refetch }
    await act(async () => { root.render(<PayPanel chainId={1} projectId={42} projectName="Project" isRevnet={false} chains={[[1, 42]]} />) })
    expect(host.textContent).not.toContain('payment details')
    expect(button('Pay').disabled).toBe(true)
  })

  it('uses the same shimmer while a verified native market loads its inventory', async () => {
    m.queries.payNftProtocol = { data: { protocol: 'defifa' }, isSuccess: true }
    m.queries.nativeInventory = { data: undefined, isSuccess: false, isError: false }
    await act(async () => root.render(<PayPanel chainId={1} projectId={42} projectName="Market" isRevnet={false} chains={[[1, 42]]} />))
    expect(host.querySelector('[aria-label="Loading payment details"]')).not.toBeNull()
    expect(host.querySelector('input[aria-label="Amount"]')).toBeNull()
    expect(wallet.writeContract).not.toHaveBeenCalled()
  })

  it('keeps native payment blocked if full inventory fails', async () => {
    m.queries.payNftProtocol = { data: { protocol: 'defifa' }, isSuccess: true }
    m.queries.nativeInventory = { data: null, isSuccess: false, isError: true, refetch: vi.fn() }
    await act(async () => { root.render(<PayPanel chainId={1} projectId={42} projectName="Market" isRevnet={false} chains={[[1, 42]]} />) })
    expect(host.textContent).toContain('Could not read Defifa NFT tiers')
    expect(host.querySelector('input[aria-label="Amount"]')).toBeNull()
  })

  it('refuses a stale generic inventory when identity proves a native market', async () => {
    m.queries.payNftProtocol = { data: { protocol: 'defifa' }, isSuccess: true }
    m.queries.nativeInventory = { data: { protocol: 'jb721' }, isSuccess: true, refetch: vi.fn() }
    await act(async () => { root.render(<PayPanel chainId={1} projectId={42} projectName="Market" isRevnet={false} chains={[[1, 42]]} />) })
    expect(host.textContent).toContain('Could not read Defifa NFT tiers')
    expect(host.querySelector('input[aria-label="Amount"]')).toBeNull()
  })

  it('uses the compact native shop without generic payment controls or a duplicate inventory table', async () => {
    m.realNativeRecovery = true
    m.queries.payNftProtocol = { data: { protocol: 'defifa' }, isSuccess: true }
    m.queries.nativeInventory = { data: {
      protocol: 'defifa', hook: TERMINAL, capabilities: { genericPay: false, genericCashOut: false, manageTiers: false },
      pricing: { currency: 1, decimals: 6, symbol: 'USDC' },
      phase: 4, tiers: [{ id: 1, name: 'Crab', price: 1250000n, discountPercent: 0, remaining: 100, currentSupply: 7n }],
    } }
    await act(async () => {
      root.render(<PayPanel chainId={1} projectId={42} projectName="Market" isRevnet={false} chains={[[1, 42]]} />)
    })
    await waitUntil(() => !!host.querySelector('[title="Add Crab to cart"]'))
    expect(host.querySelector('[title="Add Crab to cart"]')).not.toBeNull()
    expect(host.textContent).toContain('1.25 USDC')
    expect(host.querySelector('a[href^="https://metalog.money"]')).toBeNull()
    expect(host.querySelector('table')).toBeNull()
    expect(host.textContent).toContain('Protocol phase: Complete')
    expect(host.querySelector('input[aria-label="Amount"]')).toBeNull()
    expect(button('Add to balance').disabled).toBe(false)
  })
})


describe('compatible basic funding', () => {
  it.each(['native mint', 'payment approval'])('cancels an unsent %s when funding mode unmounts checkout during simulation', async leg => {
    m.realNativeRecovery = true
    vi.stubGlobal('navigator', { locks: { request: (_key: string, _options: unknown, run: (lock: object) => Promise<unknown>) => run({}) } })
    const token = leg === 'native mint' ? NATIVE : USDC
    m.queries.payNftProtocol = { data: { protocol: 'defifa' }, isSuccess: true }
    m.queries.nativeInventory = { data: {
      protocol: 'defifa', hook: TERMINAL, phase: 1, capabilities: { genericPay: false, genericCashOut: false, manageTiers: false },
      pricing: { token, currency: 1, decimals: 18, symbol: 'ETH' },
      tiers: [{ id: 1, name: 'Home team', price: 100n, remaining: 100, initial: 100, discountPercent: 0 }],
    } }
    m.nativePrepared = {
      inventory: { implementation: TERMINAL, pricing: { token, decimals: 18 } },
      transaction: buildPayTx({ chainId: 1, terminal: TERMINAL, projectId: 42n, token, amount: 100n, beneficiary: ALICE, metadata: buildDefifaPayMetadata({ metadataIdTarget: TERMINAL, tierIdsToMint: [1n] }) }),
      amount: 100n, selectedTiers: [{ tierId: 1n, count: 1n, unitPrice: 100n }], attestationDelegate: zeroAddress,
      effectiveAttestationDelegate: ALICE, effectiveDelegates: [{ tierId: 1n, delegate: ALICE }],
    }
    wallet.client.readContract.mockImplementation(async () => 0n)
    let finish!: () => void
    const released = new Promise<void>(resolve => { finish = resolve })
    wallet.client.simulateContract.mockImplementation(async request => { await released; return { request } })
    await act(async () => root.render(<PayPanel chainId={1} projectId={42} projectName="Project" isRevnet={false} chains={[[1, 42]]} />))
    await waitUntil(() => !!host.querySelector('[title="Add Home team to cart"]'))
    await act(async () => host.querySelector<HTMLButtonElement>('[title="Add Home team to cart"]')!.click())
    await click('Review mint')
    await waitUntil(() => wallet.openReviews > 0)
    await act(async () => wallet.answerReview(true))
    await waitUntil(() => wallet.client.simulateContract.mock.calls.length > 0)
    await click('Add to balance')
    expect(host.querySelector('input[aria-label="Amount"]')).not.toBeNull()
    await act(async () => { finish(); await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(wallet.writeContract).not.toHaveBeenCalled()
    expect(readDefifaWriteRecovery({ chainId: 1, projectId: 42, account: ALICE, action: 'pay' })).toBeNull()
    expect(host.querySelector('input[aria-label="Amount"]')).not.toBeNull()
  })

  it('dismisses a nonbusy unknown mint to its saved pending card and makes funding directly usable', async () => {
    m.realNativeRecovery = true
    vi.stubGlobal('navigator', { locks: { request: (_key: string, _options: unknown, run: (lock: object) => Promise<unknown>) => run({}) } })
    m.queries.payNftProtocol = { data: { protocol: 'defifa' }, isSuccess: true }
    m.queries.nativeInventory = { data: {
      protocol: 'defifa', hook: TERMINAL, phase: 1, capabilities: { genericPay: false, genericCashOut: false, manageTiers: false },
      pricing: { token: NATIVE, currency: 1, decimals: 18, symbol: 'ETH' },
      tiers: [{ id: 1, name: 'Home team', price: 100n, currentSupply: 7n, remaining: 100, initial: 100, discountPercent: 0 }],
    } }
    m.nativePrepared = {
      inventory: { implementation: TERMINAL, pricing: { token: NATIVE, decimals: 18 } },
      transaction: buildPayTx({ chainId: 1, terminal: TERMINAL, projectId: 42n, token: NATIVE, amount: 100n, beneficiary: ALICE, metadata: buildDefifaPayMetadata({ metadataIdTarget: TERMINAL, tierIdsToMint: [1n] }) }),
      amount: 100n, selectedTiers: [{ tierId: 1n, count: 1n, unitPrice: 100n }], attestationDelegate: zeroAddress,
      effectiveAttestationDelegate: ALICE, effectiveDelegates: [{ tierId: 1n, delegate: ALICE }],
    }
    await act(async () => root.render(<PayPanel chainId={1} projectId={42} projectName="Project" isRevnet={false} chains={[[1, 42]]} />))
    await waitUntil(() => !!host.querySelector('[title="Add Home team to cart"]'))
    await act(async () => host.querySelector<HTMLButtonElement>('[title="Add Home team to cart"]')!.click())
    await click('Review mint')
    wallet.writeContract.mockRejectedValueOnce(new Error('Wallet connection dropped after invocation'))
    await confirmReview()
    await waitUntil(() => !!host.textContent?.includes('wallet submission is unconfirmed'))
    const scope = { chainId: 1, projectId: 42, account: ALICE, action: 'pay' as const }
    const original = readDefifaWriteRecovery(scope)!
    expect(original.hash).toBeUndefined()
    await click('Close review')
    await waitUntil(() => !!host.textContent?.includes("Your earlier NFT mint hasn't confirmed yet."))
    expect(host.querySelector('[data-tx-confirm]')).toBeNull()
    expect(readDefifaWriteRecovery(scope)?.id).toBe(original.id)
    await click('Add to balance')
    expect(host.querySelector('input[aria-label="Amount"]')).not.toBeNull()
    expect(wallet.writeContract).toHaveBeenCalledOnce()
    expect(readDefifaWriteRecovery(scope)?.id).toBe(original.id)
  })

  it('retains the original unknown native intent through funding mode and payment-panel remount', async () => {
    m.realNativeRecovery = true
    vi.stubGlobal('navigator', { locks: { request: (_key: string, _options: unknown, run: (lock: object) => Promise<unknown>) => run({}) } })
    const scope = { chainId: 1, projectId: 42, account: ALICE, action: 'pay' as const }
    // The approval leg of a native mint, sent under the SDK hold of its namespace; its wallet reply was lost.
    const { writeHolds } = await import('@/lib/write-holds')
    const approval = encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [TERMINAL, 7n] })
    await writeHolds.open({ chainId: 1, account: ALICE, safe: false, namespace: defifaWriteNamespace(scope), call: { to: USDC, data: approval, value: 0n } })
      .send(wallet.client as never, async gate => { await gate.beforeSend(); throw new Error('The wallet reply was lost.') }).catch(() => undefined)
    const original = readDefifaWriteRecovery(scope)!
    m.queries.payNftProtocol = { data: { protocol: 'defifa' }, isSuccess: true }
    m.queries.nativeInventory = { data: {
      protocol: 'defifa', hook: TERMINAL, phase: 1, capabilities: { genericPay: false, genericCashOut: false, manageTiers: false },
      pricing: { token: NATIVE, currency: 1, decimals: 18, symbol: 'ETH' },
      tiers: [{ id: 1, name: 'Home team', price: 1n, currentSupply: 7n, remaining: 100, initial: 100, discountPercent: 0 }],
    } }
    const panel = <PayPanel chainId={1} projectId={42} projectName="Project" isRevnet={false} chains={[[1, 42]]} />
    await act(async () => root.render(panel))
    await waitUntil(() => !!host.textContent?.includes("Your earlier NFT mint hasn't confirmed yet. Check your wallet."))
    expect(host.textContent).toContain('I checked my wallet')
    await click('Add to balance')
    expect(host.querySelector('input[aria-label="Amount"]')).not.toBeNull()
    const mode = host.querySelector<HTMLSelectElement>('select[aria-label="Payment mode"]')!
    await act(async () => { mode.value = 'pay'; mode.dispatchEvent(new Event('change', { bubbles: true })) })
    await waitUntil(() => !!host.textContent?.includes("Your earlier NFT mint hasn't confirmed yet."))
    expect(readDefifaWriteRecovery(scope)?.id).toBe(original.id)
    await act(async () => root.unmount())
    root = createRoot(host)
    await act(async () => root.render(panel))
    await waitUntil(() => !!host.textContent?.includes("Your earlier NFT mint hasn't confirmed yet."))
    expect(readDefifaWriteRecovery(scope)?.id).toBe(original.id)
    expect(wallet.writeContract).not.toHaveBeenCalled()
    // The user checked their wallet: the hold ends and the NFT form returns.
    await click('I checked my wallet')
    await waitUntil(() => !host.textContent?.includes("Your earlier NFT mint hasn't confirmed yet."))
    expect(readDefifaWriteRecovery(scope)).toBeNull()
  })

  for (const identity of ['defifa', 'unknown'] as const) {
    it(`adds to balance for ${identity} identity without native pay metadata or a mint preview`, async () => {
      m.queries.payNftProtocol = identity === 'defifa'
        ? { data: { protocol: 'defifa' }, isSuccess: true }
        : { data: null, isSuccess: false, isError: true, refetch: vi.fn() }
      m.queries.nativeInventory = { data: null, isSuccess: false, isError: true, refetch: vi.fn() }
      m.prepareUserPay = vi.fn(async () => { throw new Error('unreadable') })
      m.queries.paySurface = { data: { contexts: [contextFor('native')], rulesetStart: Math.floor(Date.now() / 1000) + 3600, pausePay: true, terminals: [TERMINAL], unknown: [] }, isError: false }
      await act(async () => root.render(<PayPanel chainId={1} projectId={42} projectName="Project" isRevnet={false} chains={[[1, 42]]} />))
      if (identity === 'defifa') {
        expect(host.querySelector('input[aria-label="Amount"]')).toBeNull()
        await click('Add to balance')
      } else {
        const modeSelect = host.querySelector<HTMLSelectElement>('select[aria-label="Payment mode"]')!
        await act(async () => {
          Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(modeSelect, 'addbalance')
          modeSelect.dispatchEvent(new Event('change', { bubbles: true }))
        })
        expect(host.textContent).not.toContain('payment details')
      }
      const input = host.querySelector<HTMLInputElement>('input[aria-label="Amount"]')!
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '1')
        input.dispatchEvent(new Event('input', { bubbles: true }))
        await new Promise(resolve => setTimeout(resolve, 450))
      })
      expect(button('Add').disabled).toBe(false)
      expect(host.textContent).not.toContain('Starts in')
      await click('Add')
      expect(host.querySelector('[data-tx-confirm]')).not.toBeNull()
      expect(host.querySelector('[data-receipt-pending]')).toBeNull()
      await confirmReview()
      await waitUntil(() => wallet.awaits(sentHash(1)) || !!dialogError())
      expect(host.querySelectorAll('[data-receipt-pending]')).toHaveLength(1)
      expect(dialogError()).toBe('')
      expect(wallet.writes()).toEqual([{ functionName: 'addToBalanceOf', account: ALICE }])
      const [request] = wallet.writeContract.mock.calls[0] as unknown as [{ args: readonly unknown[] }]
      expect(request.args[0]).toBe(42n)
      expect(request.args.at(-1)).toBe('0x')
    })
  }
})

/** Any line or label the SDK's hold or recovery shows: the normal path shows none of them. */
const HOLD_COPY = [
  HELD_CONFIRMING_LINE, HELD_AWAY_SUCCESS_LINE, HELD_RELEASED_LINE, HELD_RELEASED_ELSEWHERE_LINE, HELD_EXIT_LABEL, HELD_SEND_AGAIN_LABEL,
  SAVED_ATTEMPT_CHECK_LINE, SAVED_ATTEMPT_UNREADABLE_LINE, WRITE_HOLD_PENDING_LINE, WRITE_HOLD_IN_TAB_LINE,
]
const holdCopyShown = () => HOLD_COPY.filter(line => host.textContent?.includes(line))

describe('the normal path, click for click as main', () => {
  it('pays with Pay, then Confirm & Pay: one review, one wallet prompt, its result, and no hold or recovery notice, twice in a row', async () => {
    for (const round of [1, 2]) {
      const clicksBefore = wallet.requestReview.mock.calls.length
      await reviewPayment(String(round))
      await confirmReview()
      await waitUntil(() => wallet.writeContract.mock.calls.length === round)
      expect(wallet.requestReview.mock.calls.length - clicksBefore).toBe(1)
      expect(holdCopyShown()).toEqual([])
      await act(async () => wallet.confirm(sentHash(round)))
      await waitUntil(() => !!button('Done', false))
      expect(button('Done', false), 'the confirmed payment ends on Done').toBeDefined()
      expect(holdCopyShown()).toEqual([])
      await click('Done')
    }
    expect(wallet.writes()).toEqual([{ functionName: 'pay', account: ALICE }, { functionName: 'pay', account: ALICE }])
  })
})

/** A revert as viem reports it: the terminal's or the hook's error with its arguments in `data`. */
const shortfall = (selector: '0x6b2bb382' | '0xe2d708a9', received: bigint, minimum: bigint) =>
  Object.assign(new Error('Execution reverted.'), {
    shortMessage: 'Execution reverted.',
    data: `${selector}${encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], [received, minimum]).slice(2)}`,
  })
const UNDER_MIN_LINE = 'This payment would return fewer tokens than your reviewed minimum.'
/** Core simulates at review (a warning only) and before the wallet: both meet `error`. */
const simulationsReject = (error: Error) =>
  wallet.client.simulateContract.mockRejectedValueOnce(error).mockRejectedValueOnce(error)
const allowedDecrease = () => host.querySelector<HTMLInputElement>('[data-tx-confirm] input[type="number"]')

describe('a payment that falls short of its minimum', () => {
  it.each(['issuance', 'buyback-fallback', undefined])('requotes a %s shortfall without offering to weaken the minimum', async minimumBasis => {
    const minimum = 100n * 10n ** 18n
    m.prepareUserPay = vi.fn(async () => ({ ...PREPARED, minimumBasis, minReturnedTokens: minimum,
      preview: { beneficiaryTokenCount: minimum, reservedTokenCount: 0n } }))
    simulationsReject(shortfall('0x6b2bb382', 99n, 100n))
    await reviewPayment('0.01')
    const label = minimumBasis === 'issuance' ? 'You get' : 'You get at least'
    expect(host.querySelector(`[data-row="${label}"]`)?.textContent).toBe('100 TKN')
    await confirmReview()
    await waitUntil(() => !!button('Review again', false))
    expect(allowedDecrease()).toBeNull()
    expect(dialogError()).toBe(UNDER_MIN_LINE)
    expect(wallet.writeContract).not.toHaveBeenCalled()
    await click('Review again')
    await confirmReview()
    await waitUntil(() => wallet.writeContract.mock.calls.length > 0)
    expect(vi.mocked(m.prepareUserPay).mock.calls.every(call => !(call[1] as {slippageBps?: bigint}).slippageBps)).toBe(true)
    const [request] = wallet.writeContract.mock.calls[0] as unknown as [{ args: readonly unknown[] }]
    expect(request.args[4]).toBe(minimum)
  })

  it('says why, offers a looser minimum, and pays the minimum prepared and reviewed with it', async () => {
    // 6.5% short of the minimum prepareUserPay set at its default 1%.
    simulationsReject(shortfall('0x6b2bb382', 935n, 1_000n))
    const LOOSER = { ...PREPARED, minReturnedTokens: 6n * 10n ** 20n }
    m.prepareUserPay = vi.fn(async (_client: unknown, args: { slippageBps?: bigint }) =>
      args.slippageBps === undefined ? PREPARED : LOOSER) as never
    await reviewPayment()
    // The default preparation takes the SDK's own tolerance.
    expect('slippageBps' in preparedArgs(0)).toBe(false)
    await confirmReview()
    await waitUntil(() => dialogError() === UNDER_MIN_LINE)

    expect(dialogError()).toBe(UNDER_MIN_LINE)
    expect(wallet.writeContract).not.toHaveBeenCalled()
    // 1% plus the 6.5% shortfall, rounded up to a half percent.
    expect(allowedDecrease()?.value).toBe('7.5')
    await click('Review again')
    await waitUntil(() => wallet.openReviews > 0)

    const calls = vi.mocked(m.prepareUserPay).mock.calls
    expect(preparedArgs(calls.length - 1).slippageBps).toBe(750n)
    // The review shows the minimum it sends.
    expect(host.querySelector('[data-row="You get at least"]')?.textContent).toBe('600 TKN')
    expect(allowedDecrease()).toBeNull()
    await confirmReview()
    await waitUntil(() => wallet.writeContract.mock.calls.length > 0)
    const [request] = wallet.writeContract.mock.calls[0] as unknown as [{ args: readonly unknown[] }]
    expect(request.args[4]).toBe(LOOSER.minReturnedTokens)
  })

  it('takes the allowed decrease the payer types, below half', async () => {
    simulationsReject(shortfall('0xe2d708a9', 90n, 100n))
    await reviewPayment()
    await confirmReview()
    await waitUntil(() => !!allowedDecrease())
    const input = allowedDecrease()!
    const type = (typed: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, typed)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    // 80%, and 49.999% (which rounds to the 50% limit), are refused; 3% is kept.
    await type('80')
    expect(allowedDecrease()?.value).toBe('11')
    await type('49.999')
    expect(allowedDecrease()?.value).toBe('11')
    await type('3')
    expect(allowedDecrease()?.value).toBe('3')
    await click('Review again')
    await waitUntil(() => wallet.openReviews > 0)
    const calls = vi.mocked(m.prepareUserPay).mock.calls
    expect(preparedArgs(calls.length - 1).slippageBps).toBe(300n)
  })

  it('uses a loosened tolerance for one review only', async () => {
    simulationsReject(shortfall('0x6b2bb382', 935n, 1_000n))
    const LOOSER = { ...PREPARED, minReturnedTokens: 6n * 10n ** 20n }
    m.prepareUserPay = vi.fn(async (_client: unknown, args: { slippageBps?: bigint }) =>
      args.slippageBps === undefined ? PREPARED : LOOSER) as never
    await reviewPayment()
    await confirmReview()
    await waitUntil(() => !!allowedDecrease())
    await click('Review again')
    await waitUntil(() => host.querySelector('[data-row="You get at least"]')?.textContent === '600 TKN')
    await confirmReview(false)
    await click('Close review')
    await click('Pay')
    await waitUntil(() => !!host.querySelector('[data-tx-confirm]'))
    // Closed without paying: the next review is the default one again.
    expect(host.querySelector('[data-row="You get at least"]')?.textContent).toBe('700 TKN')
    await confirmReview()
    await waitUntil(() => wallet.writeContract.mock.calls.length > 0)
    const [request] = wallet.writeContract.mock.calls[0] as unknown as [{ args: readonly unknown[] }]
    expect(request.args[4]).toBe(PREPARED.minReturnedTokens)
  })

  it('says an onchain revert reverted, and reviews it again from a fresh quote and simulation', async () => {
    await reviewPayment()
    await confirmReview()
    await waitUntil(() => wallet.awaits(sentHash(1)))
    const simulations = wallet.client.simulateContract.mock.calls.length
    await act(async () => wallet.confirm(sentHash(1), 12n, 'reverted'))
    await waitUntil(() => dialogError() === 'The payment reverted.')

    expect(dialogError()).toBe('The payment reverted.')
    // No replay at the receipt's block: its end state is not what the payment reverted on.
    expect(wallet.client.simulateContract.mock.calls.length).toBe(simulations)
    expect(allowedDecrease()).toBeNull()
    await click('Review again')
    await waitUntil(() => wallet.openReviews > 0)
    expect(dialogError()).toBe('')
    // The hold lets a canonical revert go: the fresh review sends at once, simulated at the latest block.
    await confirmReview()
    await waitUntil(() => wallet.writeContract.mock.calls.length > 1)
    expect(wallet.writes()).toEqual([{ functionName: 'pay', account: ALICE }, { functionName: 'pay', account: ALICE }])
    const simulated = wallet.client.simulateContract.mock.calls.at(-1)![0] as { blockNumber?: bigint }
    expect(simulated.blockNumber).toBeUndefined()
  })

  it('shows a reason that a lower minimum cannot fix without the retry', async () => {
    // The hook's TWAP floor: waiting, not a lower minimum, is the fix.
    simulationsReject(Object.assign(new Error('Execution reverted.'), {
      shortMessage: 'Execution reverted.',
      data: `0xe490a239${encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], [1n, 2n]).slice(2)}`,
    }))
    await reviewPayment()
    await confirmReview()
    await waitUntil(() => !!dialogError())
    expect(dialogError()).toBe("The token's price moved too fast to buy safely, so wait a few minutes and try again.")
    expect(allowedDecrease()).toBeNull()
    expect(button('Try again')).toBeDefined()
  })

  it('says a payment that would return no tokens, with no looser minimum to try', async () => {
    simulationsReject(shortfall('0x6b2bb382', 0n, 100n))
    await reviewPayment()
    await confirmReview()
    await waitUntil(() => !!dialogError())
    expect(dialogError()).toBe('This payment would return no tokens.')
    expect(allowedDecrease()).toBeNull()
    expect(button('Try again')).toBeDefined()
  })

  it("shows the network line for a failure it cannot read, never its text or a cancel", async () => {
    simulationsReject(new Error('header not found'))
    await reviewPayment()
    await confirmReview()
    await waitUntil(() => !!dialogError())
    expect(dialogError()).toBe("The network returned an error. Check your wallet's activity, then try again.")
    expect(wallet.writeContract).not.toHaveBeenCalled()
    expect(allowedDecrease()).toBeNull()
    expect(button('Try again')).toBeDefined()
    await click('Close review')
    expect(button('OK').closest('[role="alert"]')).not.toBeNull()
    await click('OK')
    expect(button('OK', false)).toBeUndefined()
    expect(wallet.writeContract).not.toHaveBeenCalled()
  })
})

describe("a payment whose pool price couldn't be read", () => {
  const FAILED = { ...PREPARED, minimumBasis: 'buyback-fallback', minReturnedTokens: 5n * 10n ** 20n, quoteFailed: true }
  const panelNotice = () => [...host.querySelectorAll('p')].some(p =>
    !p.closest('[data-tx-confirm]') && p.textContent?.includes(PAY_QUOTE_FAILED_MESSAGE))
  /** The open review says so, beside the minimum it sends. */
  const reviewNotice = () => wallet.openReviews > 0 &&
    (wallet.requestReview.mock.calls.at(-1)?.[0] as { context: { value: string }[] }).context.some(row => row.value === PAY_QUOTE_FAILED_MESSAGE)

  it('says so in the review it signs, beside the minimum it sends, and stops saying so once sent', async () => {
    m.prepareUserPay = vi.fn(async () => FAILED)
    await enterAmount()
    expect(panelNotice()).toBe(true)
    await click('Pay')
    await waitUntil(() => wallet.openReviews > 0)

    expect(reviewNotice()).toBe(true)
    expect(panelNotice()).toBe(false)
    expect(host.querySelector('[data-row="You get at least"]')?.textContent).toBe('500 TKN')
    await confirmReview()
    await waitUntil(() => wallet.writeContract.mock.calls.length > 0)
    const [request] = wallet.writeContract.mock.calls[0] as unknown as [{ args: readonly unknown[] }]
    expect(request.args[4]).toBe(FAILED.minReturnedTokens)
    expect(reviewNotice()).toBe(false)
    expect(panelNotice()).toBe(false)
  })

  it('says nothing in the review of a payment its pool priced', async () => {
    await reviewPayment()
    await waitUntil(() => wallet.openReviews > 0)
    expect(wallet.openReviews).toBe(1)
    expect(reviewNotice()).toBe(false)
  })

  it('shows Refreshing while Try again reads the pool, then the fresh result', async () => {
    let answer!: (value: unknown) => void
    m.prepareUserPay = vi.fn()
      .mockResolvedValueOnce(FAILED)
      .mockReturnValueOnce(new Promise(resolve => { answer = resolve })) as never
    await enterAmount()
    await click('Try again')
    await waitUntil(() => !!host.textContent?.includes('Refreshing…'))

    expect(host.textContent).toContain('Refreshing…')
    expect(panelNotice()).toBe(false)
    expect(button('Try again', false)).toBeUndefined()
    await act(async () => answer(PREPARED))
    await waitUntil(() => !host.textContent?.includes('Refreshing…'))
    expect(panelNotice()).toBe(false)
  })

  it('keeps the notice, not Refreshing, through a refetch the payer did not ask for', async () => {
    let answer!: (value: unknown) => void
    m.prepareUserPay = vi.fn()
      .mockResolvedValueOnce(FAILED)
      .mockReturnValueOnce(new Promise(resolve => { answer = resolve })) as never
    await enterAmount()
    await act(async () => { void prepareQueries.refetchQueries({ queryKey: ['prepareUserPay'] }) })
    await waitUntil(() => vi.mocked(m.prepareUserPay).mock.calls.length === 2)
    // Let the panel render the fetch in flight.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)) })
    expect(prepareQueries.isFetching()).toBe(1)

    expect(panelNotice()).toBe(true)
    expect(host.textContent).not.toContain('Refreshing…')
    await act(async () => answer(FAILED))
    await waitUntil(() => false)
    expect(panelNotice()).toBe(true)
    expect(host.textContent).not.toContain('Refreshing…')
  })

  it("drops the warning as the amount changes, until the new amount's own quote says so", async () => {
    let answer!: (value: unknown) => void
    m.prepareUserPay = vi.fn()
      .mockResolvedValueOnce(FAILED)
      .mockReturnValueOnce(new Promise(resolve => { answer = resolve })) as never
    await enterAmount('1')
    expect(panelNotice()).toBe(true)

    await typeAmount('2')
    // Still debouncing: the warning was the old amount's.
    expect(panelNotice()).toBe(false)
    await waitUntil(() => vi.mocked(m.prepareUserPay).mock.calls.length === 2)
    // Quoting the new amount over the old one's placeholder: no warning, no Refreshing.
    expect(panelNotice()).toBe(false)
    expect(host.textContent).not.toContain('Refreshing…')

    await act(async () => answer(FAILED))
    await waitUntil(panelNotice)
    expect(panelNotice()).toBe(true)
  })

  it('drops the review warning beside an error the review shows', async () => {
    m.prepareUserPay = vi.fn(async () => FAILED)
    await reviewPayment()
    await waitUntil(() => wallet.openReviews > 0)
    expect(reviewNotice()).toBe(true)
    await act(async () => wallet.connect(BOB))
    await confirmReview()
    await waitUntil(() => !!dialogError())

    expect(dialogError()).toBe(CHANGED)
    expect(reviewNotice()).toBe(false)
  })

  it('stays out of the way of an error a fresh price cannot fix', async () => {
    m.prepareUserPay = vi.fn(async () => FAILED)
    m.queries.paySurface = {
      data: { contexts: [contextFor('native')], rulesetStart: 0, pausePay: true, terminals: [TERMINAL], unknown: [] },
      isError: false,
    }
    await act(async () =>
      root.render(<PayPanel chainId={1} projectId={42} projectName="Project" isRevnet={false} chains={[[1, 42]]} />),
    )
    await typeAmount('1')
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 450)) })
    await waitUntil(() => vi.mocked(m.prepareUserPay).mock.calls.length > 0)
    await waitUntil(() => false)

    expect(host.textContent).toContain('Payments are paused under the current rules.')
    expect(panelNotice()).toBe(false)
  })
})

describe("paying another chain's deployment", () => {
  const renderGroup = () => act(async () =>
    root.render(<PayPanel chainId={1} projectId={42} projectName="Project" isRevnet={false} chains={[[1, 42], [8453, 7]]} />))
  async function pickBase() {
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Chain"]')!
    await act(async () => { select.value = '8453'; select.dispatchEvent(new Event('change', { bubbles: true })) })
  }
  const BASE_LINKED = [{ peerChainId: 1, projectId: 42n }, { peerChainId: 8453, projectId: 7n }]

  it('pays the Base project the registry links, with one review and no added step', async () => {
    m.resolveSuckers = vi.fn(async () => BASE_LINKED)
    wallet.switchChain.mockImplementation((async ({ chainId }: { chainId: number }) => { m.walletChain = chainId }) as never)
    await renderGroup(); await pickBase()
    await typeAmount('1'); await settle()
    await waitUntil(() => button('Pay', false)?.disabled === false)
    expect(m.resolveSuckers).toHaveBeenCalledWith(expect.objectContaining({ chainId: 1, projectId: 42n, version: 6 }))
    await click('Pay')
    const reviews = wallet.requestReview.mock.calls.length
    await confirmReview()
    await waitUntil(() => wallet.writeContract.mock.calls.length === 1)
    expect(wallet.requestReview.mock.calls.length - reviews).toBe(1)
    const [request] = wallet.writeContract.mock.calls[0] as unknown as [{ functionName: string; args: readonly unknown[] }]
    expect(request.functionName).toBe('pay')
    expect(request.args[0]).toBe(7n)
  })

  it('refuses a Base project the registry does not link, with one line and no write', async () => {
    m.resolveSuckers = vi.fn(async () => [{ peerChainId: 1, projectId: 42n }, { peerChainId: 8453, projectId: 8n }])
    await renderGroup(); await pickBase()
    await typeAmount('1'); await settle()
    await waitUntil(() => !!host.textContent?.includes("The Base project listed here isn't linked onchain."))
    expect(host.textContent).toContain("The Base project listed here isn't linked onchain.")
    expect(button('Pay').disabled).toBe(true)
    await click('Pay')
    expect(host.querySelector('[data-tx-confirm]')).toBeNull()
    expect(wallet.writeContract).not.toHaveBeenCalled()
  })

  it('says it could not confirm Base when the registry read fails', async () => {
    m.resolveSuckers = vi.fn(async () => { throw new Error('rpc down') })
    await renderGroup(); await pickBase()
    await typeAmount('1'); await settle()
    await waitUntil(() => !!host.textContent?.includes("Couldn't confirm Base belongs to this project."))
    expect(host.textContent).toContain("Couldn't confirm Base belongs to this project.")
    expect(button('Pay').disabled).toBe(true)
  })

  it('shows the button loading while the registry read is pending', async () => {
    m.resolveSuckers = () => new Promise(() => {})
    await renderGroup(); await pickBase()
    await typeAmount('1'); await settle()
    expect(button('Checking…').disabled).toBe(true)
    expect(host.querySelector('[role="alert"]')).toBeNull()
  })

  it("pays the page's own deployment without waiting for the registry", async () => {
    m.resolveSuckers = () => new Promise(() => {})
    await renderGroup()
    await typeAmount('1'); await settle()
    await waitUntil(() => button('Pay', false)?.disabled === false)
    expect(button('Pay').disabled).toBe(false)
  })
})

describe('an ERC-20 payment authorized through Permit2', () => {
  const PERMIT2 = '0x000000000022D473030F116dDEE9F6B43aC78BA3' as Address
  const SIGNATURE = `0x${'cd'.repeat(65)}` as const
  const authorization = {
    chainId: 1 as const, token: USDC, spender: TERMINAL, amount: 1_000_000n,
    expiration: 2_000_000_000, nonce: 3, sigDeadline: 2_000_000_000n,
  }
  const plan = (needsTokenApproval: boolean) => {
    const data = { kind: 'permit2', needsTokenApproval, authorization }
    m.queries.payAuthorization = { data, refetch: vi.fn(async () => ({ data })) }
  }
  const sent = (index: number) => (wallet.writeContract.mock.calls[index] as unknown[])[0] as { address: Address; functionName: string; args: readonly unknown[] }

  beforeEach(() => {
    m.token = 'erc20'
    m.prepareUserPay = vi.fn(async () => ({ ...PREPARED, metadata: '0x' }))
    permit.sign = vi.fn(async () => ({ owner: ALICE, authorization, signature: SIGNATURE }))
  })

  it('signs first, approves Permit2 once, then pays with the signed allowance in its metadata', async () => {
    plan(true)
    await reviewPayment()
    await confirmReview()
    await waitUntil(() => wallet.awaits(sentHash(1)))
    // Nothing reached the wallet before the signature.
    // The third argument is the panel's own last check, which core runs as the signature is asked for.
    expect(permit.sign).toHaveBeenCalledWith(authorization, ALICE, expect.any(Function))
    expect(sent(0)).toMatchObject({ address: USDC, functionName: 'approve', args: [PERMIT2, 2n ** 256n - 1n] })
    await act(async () => wallet.confirm(sentHash(1)))
    await waitUntil(() => wallet.writes().length === 2)
    expect(sent(1).functionName).toBe('pay')
    expect(sent(1).args.at(-1)).toBe(addPermit2PayMetadata({ authorization, signature: SIGNATURE }))
  })

  it('needs no approval once Permit2 is approved: one signature, one payment', async () => {
    plan(false)
    await reviewPayment()
    await confirmReview()
    await waitUntil(() => wallet.writes().length === 1)
    expect(permit.sign).toHaveBeenCalledTimes(1)
    expect(sent(0).functionName).toBe('pay')
    expect(String(sent(0).args.at(-1))).toContain('cd'.repeat(65))
  })

  it('sends nothing when the payer declines the signature', async () => {
    plan(true)
    permit.sign = vi.fn(async () => { throw Object.assign(new Error('User rejected the request.'), { code: 4001 }) })
    await reviewPayment()
    await confirmReview()
    await waitUntil(() => vi.mocked(permit.sign).mock.calls.length === 1)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
    expect(wallet.writes()).toEqual([])
  })
})

/**
 * The inventory shows a collection whether or not payments reach it. Items are added and bought
 * only while the chain's active pay hook is that same collection; a payment that buys none is
 * never held up by it.
 */
describe('NFT purchases and the active collection', () => {
  const COLLECTION = '0x7777777777777777777777777777777777777777' as Address
  const REPLACEMENT = '0x8888888888888888888888888888888888888888' as Address
  const UNAVAILABLE = `NFT purchases are unavailable on ${chainName(1)}.`
  const NO_MINT = 'This payment won’t mint an NFT.'
  const hat = { id: 1, price: 10n ** 15n, discountPercent: 0, remaining: 5, initial: 10, cantBuyWithCredits: false }
  const shopOf = (hook: Address, pricing = { currency: 61166, decimals: 18 }, price = hat.price) =>
    inventoryOf({ hook, idTarget: hook, pricingCurrency: pricing.currency, pricingDecimals: pricing.decimals, tiers: [{ ...hat, price }] })
  const routeFor = (token: Address, unit: bigint) =>
    ({ data: { [`${token.toLowerCase()}:false:${TERMINAL.toLowerCase()}`]: { supported: true, pricePerUnit: unit } }, isLoading: false })
  const activeRead = (hook: Address | null, patch: Record<string, unknown> = {}) =>
    ({ data: hook, isSuccess: true, isError: false, isFetching: false, refetch: vi.fn(), ...patch })
  const resolved = (hook: Address | null) => vi.fn(async () => (hook ? { hook, store: hook, ruleset: null } : null))
  const amountField = () => host.querySelector<HTMLInputElement>('input[aria-label="Amount"]')!
  const cardButtons = () => [...host.querySelectorAll<HTMLButtonElement>('[data-nft-checkout-tier="1"] button')]
  const tierCalls = () => vi.mocked(m.prepareUserPay).mock.calls
    .map(call => (call as unknown[])[1] as { amount: bigint; tiers?: { metadataIdTarget: Address; tierIdsToMint: bigint[] } })

  type Cart = ReturnType<typeof import('@/components/project/ShopCartProvider').useShopCart>
  let cart!: Cart
  let panel!: () => ReactNode
  /** The pay card beside the page's real cart. */
  async function mount(chains: [number, number][] = [[1, 42]]) {
    m.realCart = true
    const { ShopCartProvider, useShopCart } = await vi.importActual<typeof import('@/components/project/ShopCartProvider')>('@/components/project/ShopCartProvider')
    function Probe() {
      cart = useShopCart()
      return null
    }
    panel = () => (
      <ShopCartProvider chainId={1}>
        <Probe />
        <OverviewShopPreviewHost />
        <PayPanel chainId={1} projectId={42} projectName="Project" isRevnet={false} chains={chains} />
      </ShopCartProvider>
    )
    await act(async () => root.render(panel()))
  }
  const rerender = () => act(async () => root.render(panel()))
  /** A hat chosen from the active collection, priced and ready to pay. */
  function suggestedList() {
    return button('Add').closest('ul')!
  }

  async function chooseHat(quantity = 1) {
    await act(async () => cart.setQuantity(1, quantity, { tierId: 1, name: 'Hat' }, COLLECTION))
    await waitUntil(() => tierCalls().some(args => !!args.tiers) && button('Pay', false)?.disabled === false)
    expect(button('Pay').disabled).toBe(false)
  }

  beforeEach(() => {
    m.queries.nativeInventory = shopOf(COLLECTION)
    m.queries.payShopRoutes = routeFor(NATIVE, 10n ** 18n)
  })

  async function previousShopPayment() {
    const { payIntent } = await import('@bananapus/nana-sdk-core/review')
    const { writeHolds } = await import('@/lib/write-holds')
    const amount = 10n ** 16n
    const previous = buildPayTx({ chainId: 1, terminal: TERMINAL, projectId: 42n, token: NATIVE, amount,
      beneficiary: ALICE, memo: 'I believe', minReturnedTokens: PREPARED.minReturnedTokens, metadata: PREPARED.metadata })
    const call = { to: TERMINAL, data: encodeFunctionData(previous), value: amount }
    const held = writeHolds.open({ chainId: 1, account: ALICE, namespace: payIntent({ chainId: 1, project: 42, beneficiary: ALICE }), safe: false, call })
    const hash = await held.send(wallet.client as never, async gate => {
      await gate.beforeSend()
      const submitted = await wallet.writeContract(previous)
      gate.afterSubmit(submitted)
      return submitted
    })
    wallet.confirm(hash)
    await held.onReceipt(await wallet.client.getTransactionReceipt({ hash }) as never, wallet.client as never)
    expect(held.unacknowledgedSuccess()?.hash).toBe(hash)
    return { held, hash, amount }
  }

  async function repeatShopPayment(memo: string) {
    const { held, hash, amount } = await previousShopPayment()
    m.queries.nativeInventory = shopOf(COLLECTION, undefined, amount)
    await mount()
    await chooseHat()
    await typeAmount('0.01')
    const note = host.querySelector<HTMLInputElement>('[placeholder="Add a public note"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(note, memo)
      note.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click('Pay')
    await waitUntil(() => !!button('Start a new payment', false) || wallet.openReviews > 0)
    if (wallet.openReviews) await confirmReview()
    await vi.waitFor(() => expect(button('Start a new payment', false)).toBeDefined())
    expect(host.textContent).toContain('Your previous payment was confirmed.')
    expect(host.querySelector('[data-status] a')?.getAttribute('href')).toContain(hash)
    expect(host.textContent).not.toContain(HELD_SEND_AGAIN_LABEL)
    expect(dialogButton('Try again')).toBeUndefined()
    expect(wallet.writeContract).toHaveBeenCalledTimes(1)
    expect(held.unacknowledgedSuccess()?.hash).toBe(hash)
    return { held, amount }
  }

  it.each(['I believe', 'Still believe'])('opens one fresh review for an intentional repeat shop purchase with memo "%s"', async memo => {
    const { amount } = await repeatShopPayment(memo)
    const fresh = vi.spyOn(displayQueries, 'invalidateQueries').mockImplementationOnce(filters => prepareQueries.invalidateQueries(filters))
    const prepares = tierCalls().length
    const repeat = button('Start a new payment')
    await act(async () => { repeat.click(); repeat.click() })
    await waitUntil(() => wallet.openReviews > 0)
    expect(wallet.openReviews).toBe(1)
    expect(tierCalls().length).toBeGreaterThan(prepares)
    fresh.mockRestore()
    expect(wallet.writeContract).toHaveBeenCalledTimes(1)
    await confirmReview()
    await waitUntil(() => wallet.writeContract.mock.calls.length === 2)
    expect(wallet.writeContract.mock.calls[1]?.[0]).toMatchObject({ value: amount, args: [42n, NATIVE, amount, ALICE, PREPARED.minReturnedTokens, memo, PREPARED.metadata] })
  })

  it('keeps a purchase that settles elsewhere during an open review from sending another payment', async () => {
    m.queries.nativeInventory = shopOf(COLLECTION, undefined, 10n ** 16n)
    await mount()
    await chooseHat()
    await typeAmount('0.01')
    await click('Pay')
    await waitUntil(() => wallet.openReviews === 1)
    const { held, hash } = await previousShopPayment()
    await confirmReview()
    await waitUntil(() => !!button('Start a new payment', false))
    expect(wallet.writeContract).toHaveBeenCalledTimes(1)
    expect(host.textContent).toContain('Your previous payment was confirmed.')
    expect(dialogButton('Try again')).toBeUndefined()
    expect(held.unacknowledgedSuccess()?.hash).toBe(hash)
  })

  it('leaves a previous purchase unacknowledged when checkout closes and opens no wallet request on review cancellation', async () => {
    const { held } = await repeatShopPayment('I believe')
    await click('Close review')
    expect(held.unacknowledgedSuccess()?.hash).toBe(sentHash(1))
    await click('Pay')
    await waitUntil(() => !!button('Start a new payment', false) || wallet.openReviews > 0)
    if (wallet.openReviews) await confirmReview()
    await waitUntil(() => !!button('Start a new payment', false))
    await click('Start a new payment')
    await waitUntil(() => wallet.openReviews === 1)
    await confirmReview(false)
    expect(wallet.writeContract).toHaveBeenCalledTimes(1)
  })

  it('drops repeat consent when the wallet switches while the fresh quote is loading', async () => {
    await repeatShopPayment('Still believe')
    let finish!: (result: typeof PREPARED) => void
    vi.mocked(m.prepareUserPay).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const refresh = vi.spyOn(displayQueries, 'invalidateQueries').mockImplementationOnce(filters => prepareQueries.invalidateQueries(filters))
    await click('Start a new payment')
    await waitUntil(() => !!finish)
    await act(async () => { wallet.connect(BOB); finish(PREPARED) })
    await waitUntil(() => button('Pay', false)?.disabled === false)
    expect(wallet.openReviews).toBe(0)
    expect(host.querySelector('[data-tx-confirm]')).toBeNull()
    expect(wallet.writeContract).toHaveBeenCalledTimes(1)
    refresh.mockRestore()
  })

  it.each([false, true])('shows and signs 100 GLAMSTERDAMNED for 0.01 ETH at 10,000 per ETH, with shop item %s', async shop => {
    m.symbol = 'GLAMSTERDAMNED'
    const minimum = 100n * 10n ** 18n
    const amount = 10n ** 16n
    const terminal = jbV6ContractAddress[JBCoreContracts.JBMultiTerminal][1]
    m.queries.paySurface = surfaceWith({ contexts: [{ ...contextFor('native'), terminal }], terminals: [terminal] })
    m.queries.nativeInventory = shopOf(COLLECTION, undefined, amount)
    m.queries.payShopRoutes = { data: { [`${NATIVE.toLowerCase()}:false:${terminal.toLowerCase()}`]: { supported: true, pricePerUnit: 10n ** 18n } } }
    m.prepareUserPay = vi.fn(async (_client: unknown, args: { amount: bigint; tiers?: unknown }) => ({
      metadata: args.tiers ? OTHER_METADATA : '0x', minimumBasis: 'issuance',
      preview: { beneficiaryTokenCount: args.amount * 10_000n, reservedTokenCount: 0n },
      minReturnedTokens: args.amount * 10_000n,
    })) as never
    await mount()
    if (shop) await chooseHat()
    await typeAmount('0.01')
    await vi.waitFor(() => expect(host.textContent).toContain('You get100 GLAMSTERDAMNED'))
    await click('Pay')
    await waitUntil(() => wallet.openReviews > 0)
    expect(host.querySelector('[data-row="You get"]')?.textContent, host.textContent ?? '').toContain('100 GLAMSTERDAMNED')
    expect(host.querySelector('[data-row="You get at least"]')).toBeNull()
    const [review] = wallet.requestReview.mock.calls.at(-1) as unknown as [{ context: { label: string; value: string; lines?: string[] }[] }]
    const row = review.context.find(row => row.label === 'You get')
    expect(row?.value).toBe('100 GLAMSTERDAMNED')
    if (shop) expect(row?.lines).toEqual(['1 Hat'])
    await confirmReview()
    await waitUntil(() => wallet.writeContract.mock.calls.length > 0)
    const [request] = wallet.writeContract.mock.calls[0] as unknown as [{ args: readonly unknown[]; value: bigint }]
    expect(request.value).toBe(10n ** 16n)
    expect(request.args[4]).toBe(minimum)
    expect(request.args[6]).toBe(shop ? OTHER_METADATA : '0x')
    await waitUntil(() => wallet.awaits(sentHash(1)))
    await act(async () => {
      wallet.confirm(sentHash(1))
      const mined = await wallet.client.getTransactionReceipt({ hash: sentHash(1) })
      const pay = { rulesetId: 2n, rulesetCycleNumber: 1n, projectId: 42n, payer: ALICE, beneficiary: ALICE,
        amount, newlyIssuedTokenCount: minimum, memo: '', metadata: request.args[6], caller: ALICE }
      Object.assign(mined, { logs: [receiptEvent(jbMultiTerminalAbi, 'Pay', terminal, pay)] })
    })
    await waitUntil(() => !!host.querySelector('[aria-label="Payment receipt"]'))
    expect(host.querySelector('[aria-label="Payment receipt"]')?.textContent).toContain('100 GLAMSTERDAMNED')
  })

  it('acknowledges a cancelled checkout without changing the draft and shows a later cancellation', async () => {
    await mount()
    await chooseHat(2)
    const note = host.querySelector<HTMLInputElement>('input[aria-label="Note"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(note, 'For the team')
      note.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const amount = amountField().value
    for (let attempt = 1; attempt <= 2; attempt++) {
      await click('Pay')
      await confirmReview(false)
      await waitUntil(() => dialogError() === REVIEW_CLOSED_LINE)
      await click('Close review')
      const ok = button('OK')
      expect(ok.closest('[role="alert"]')?.textContent).toBe(REVIEW_CLOSED_LINE + ' OK')
      ok.focus()
      await click('OK')
      expect(host.textContent).not.toContain(REVIEW_CLOSED_LINE)
      expect(document.activeElement).toBe(note)
      expect(amountField().value).toBe(amount)
      expect(note.value).toBe('For the team')
      expect(cart.quantities).toEqual({ 1: 2 })
      expect(wallet.requestReview).toHaveBeenCalledTimes(attempt)
      expect(wallet.writeContract).not.toHaveBeenCalled()
    }
  })

  it.each([false, true])('shows only minted quantities and preserves a new cart, including edits before confirmation (%s)', async edited => {
    m.queries.nativeInventory = inventoryOf({ hook: COLLECTION, idTarget: COLLECTION, pricingCurrency: 61166, pricingDecimals: 18,
      tiers: [hat, { ...hat, id: 2 }] })
    const terminal = jbV6ContractAddress[JBCoreContracts.JBMultiTerminal][1]
    m.queries.paySurface = surfaceWith({ contexts: [{ ...contextFor('native'), terminal }], terminals: [terminal] })
    m.queries.payShopRoutes = { data: { [`${NATIVE.toLowerCase()}:false:${terminal.toLowerCase()}`]: { supported: true, pricePerUnit: 10n ** 18n } } }
    m.queries.shopMedia = { 1: { name: 'Hat', image: '/hat.png' } }
    await mount()
    await chooseHat(2)
    await click('Pay')
    await confirmReview()
    await waitUntil(() => wallet.awaits(sentHash(1)))
    m.queries.shopMedia = { 1: { name: 'Changed artwork', image: '/other.png' } }
    if (edited) await act(async () => cart.setQuantity(1, 1))
    await rerender()
    const amount = { token: NATIVE, value: hat.price * 2n, decimals: 18, currency: 61166 }
    const payment = { rulesetId: 2n, projectId: 42n, payer: ALICE, beneficiary: ALICE, newlyIssuedTokenCount: 0n }
    await act(async () => {
      wallet.confirm(sentHash(1))
      const mined = await wallet.client.getTransactionReceipt({ hash: sentHash(1) })
      Object.assign(mined, { logs: [
        receiptEvent(jbMultiTerminalAbi, 'Pay', terminal, { ...payment, caller: ALICE, rulesetCycleNumber: 1n, amount: amount.value, memo: '', metadata: '0x' }),
        receiptEvent(jb721TiersHookAbi, 'Transfer', COLLECTION, { tokenId: 1n, from: zeroAddress, to: ALICE }),
        receiptEvent(jb721TiersHookAbi, 'Mint', COLLECTION, { tokenId: 1n, tierId: 1n, totalAmountPaid: amount.value, beneficiary: ALICE, caller: terminal }),
        receiptEvent(jb721TiersHookAbi, 'AddPayCredits', COLLECTION, { amount: hat.price, newTotalCredits: hat.price, account: ALICE, caller: terminal }),
        receiptEvent(jbMultiTerminalAbi, 'HookAfterRecordPay', terminal, { hook: COLLECTION, caller: ALICE, specificationAmount: 0n, context: {
          ...payment, amount, forwardedAmount: amount, weight: 1n, hookMetadata: '0x', payerMetadata: '0x',
        } }),
      ] })
    })
    await waitUntil(() => !!host.querySelector('[aria-label="Payment receipt"]'))
    const receipt = host.querySelector('[aria-label="Payment receipt"]')
    expect(cart.count).toBe(edited ? 1 : 0)
    // Even reselecting the exact original quantities while the receipt is open starts a new cart.
    await act(async () => cart.setQuantity(1, 2, { tierId: 1, name: 'New hat' }, COLLECTION))
    await act(async () => cart.setQuantity(2, 1, { tierId: 2, name: 'Scarf' }, COLLECTION))
    expect(cart.quantities).toEqual({ 1: 2, 2: 1 })
    expect(receipt?.querySelector('figcaption')?.textContent).toBe('Hat')
    expect(receipt?.querySelector('figure img')?.getAttribute('src')).toBe('/hat.png')
    expect(receipt?.textContent).toContain('Shop credits earned0.001 ETH')
    expect(wallet.writes().map(write => write.functionName)).toEqual(['pay'])
  })

  it('uses the selected hook’s oracle for shop credit and item checkout, including after a collection change', async () => {
    m.realShopRoutes = true
    const oracle = '0x3333333333333333333333333333333333333333'
    const inventoryAt = (hook: Address) => {
      const inventory = shopOf(hook, { currency: 2, decimals: 2 }, 100n)
      return { ...inventory, data: { ...inventory.data, pricing: { currency: 2, decimals: 2, symbol: 'USD' }, configFlags: { preventOverspending: false } } }
    }
    m.queries.nativeInventory = inventoryAt(COLLECTION)
    wallet.client.readContract.mockImplementation(async (request) => {
      const { address } = request as typeof request & { address: Address }
      if (request.functionName === 'PRICES') return address === COLLECTION ? zeroAddress : oracle
      // A chain-wide feed exists even while the first shop has no oracle.
      if (request.functionName === 'pricePerUnitOf') return (address === oracle ? 2n : 1n) * 10n ** 15n
      throw new Error('Unexpected shop read')
    })
    await mount()
    await typeAmount('0.00999')
    await vi.waitFor(() => expect(host.textContent).toContain('700 TKN'))
    expect(wallet.client.readContract).toHaveBeenCalledWith(expect.objectContaining({ address: COLLECTION, functionName: 'PRICES' }))
    expect(wallet.client.readContract).not.toHaveBeenCalledWith(expect.objectContaining({ functionName: 'pricePerUnitOf' }))
    expect(host.textContent).not.toContain('shop credit')
    expect(host.textContent).not.toContain('Paying could also get you')
    expect(button('Add', false)).toBeUndefined()
    expect(button('Pay').disabled).toBe(false)
    await act(async () => cart.setQuantity(1, 1, undefined, COLLECTION))
    expect(host.textContent).toContain('No directly accepted payment token has a verified price feed')
    expect(button('Pay').disabled).toBe(true)
    await act(async () => cart.clear())

    m.queries.nativeInventory = inventoryAt(REPLACEMENT)
    await rerender()
    await typeAmount('0.00999')
    await vi.waitFor(() => expect(host.textContent).toContain('4.99 USD in shop credits you could put toward these:'))
    expect(wallet.client.readContract).toHaveBeenCalledWith(expect.objectContaining({ address: oracle, functionName: 'pricePerUnitOf', args: [42n, 61166n, 2n, 18n] }))
    await click('Add')
    await vi.waitFor(() => expect(host.textContent).toContain('0.99 USD of shop credits'))
    expect(cart.count).toBe(4)
  })

  it('normalizes matching currency IDs at different decimals without an oracle read', async () => {
    m.realShopRoutes = true
    const inventory = shopOf(COLLECTION, { currency: 61166, decimals: 6 }, 1000000n)
    m.queries.nativeInventory = { ...inventory, data: { ...inventory.data, configFlags: { preventOverspending: false } } }
    await mount()
    await typeAmount('1.1234569')
    await vi.waitFor(() => expect(host.textContent).toContain('1.123456 ETH in shop credits you could put toward these:'))
    expect(wallet.client.readContract).not.toHaveBeenCalledWith(expect.objectContaining({ functionName: 'PRICES' }))
    expect(wallet.client.readContract).not.toHaveBeenCalledWith(expect.objectContaining({ functionName: 'pricePerUnitOf' }))
  })

  it('shows just the new credit in shop units when an empty cart earns it without any project tokens', async () => {
    const inventory = shopOf(COLLECTION)
    m.queries.nativeInventory = { ...inventory, data: { ...inventory.data, pricing: { currency: 2, decimals: 2, symbol: 'USD' }, configFlags: { preventOverspending: false } } }
    m.queries.payShopRoutes = routeFor(NATIVE, 2n * 10n ** 15n)
    m.queries.payShopCredits = { data: 10000n, isLoading: false }
    m.prepareUserPay = vi.fn(async () => ({ ...PREPARED, minReturnedTokens: 0n, preview: { beneficiaryTokenCount: 0n, reservedTokenCount: 0n } }))
    await mount()
    await typeAmount('0.00999')
    await vi.waitFor(() => expect(host.textContent).toContain('4.99 USD of shop credits'))
    expect(host.querySelector('[aria-label="Calculating token return"]')).toBeNull()
    expect(host.textContent).not.toContain('104.99')
    expect(cart.count).toBe(0)
    // No positive amount can be claimed from a strict, unreadable or inactive collection.
    for (const configFlags of [{ preventOverspending: true }, null]) {
      m.queries.nativeInventory = { ...inventory, data: { ...inventory.data, configFlags } }
      await rerender()
      expect(host.textContent).not.toContain('of shop credits')
    }
    m.queries.nativeInventory = { ...inventory, data: { ...inventory.data, configFlags: { preventOverspending: false } } }
    m.queries.payActiveNftHook = activeRead(null)
    await rerender()
    expect(host.textContent).not.toContain('of shop credits')
  })

  it('uses full selected prices when existing credit makes a larger selection affordable', async () => {
    const inventory = shopOf(COLLECTION)
    m.queries.nativeInventory = { ...inventory, data: { ...inventory.data, configFlags: { preventOverspending: false } } }
    m.queries.payShopCredits = { data: 9n * 10n ** 14n, isLoading: false }
    await mount()
    await typeAmount('0.0016')
    await waitUntil(() => !!button('Add', false))
    await click('Add')
    expect(cart.count).toBe(2)
    await waitUntil(() => !!tierCalls().at(-1)?.tiers && !button('Pay').disabled)
    expect(amountField().value).toBe('0.0016')
    expect(host.textContent).not.toContain('of shop credits')
    expect(host.textContent).toContain('Shop credit applied−0.0004 ETH')
    expect(host.textContent).not.toContain('−0.0009 ETH')
  })

  it.each([[USDC_ADDRESSES[1], true], [USDC, false]] as const)('checks the actual token address before quoting shop credits for %s', async (token, known) => {
    const inventory = shopOf(COLLECTION)
    m.queries.nativeInventory = { ...inventory, data: { ...inventory.data, configFlags: { preventOverspending: false } } }
    m.queries.paySurface = surfaceWith({ contexts: [{ ...contextFor('erc20'), token }] })
    m.queries.payShopRoutes = routeFor(token, 10n ** 6n)
    await mount()
    await typeAmount('1')
    await vi.waitFor(() => expect(host.textContent).toContain('700 TKN'))
    expect(host.textContent!.includes('1 ETH in shop credits you could put toward these:')).toBe(known)
  })

  it('omits new credits when the winning payment route can change the delivered amount', async () => {
    const [router] = knownPaymentRouterEntries(1)
    const inventory = shopOf(COLLECTION)
    m.queries.nativeInventory = { ...inventory, data: { ...inventory.data, configFlags: { preventOverspending: false } } }
    m.queries.paySurface = surfaceWith({ terminals: [TERMINAL, router] })
    m.prepareBestUserPay = vi.fn(async () => ({ ...PREPARED, type: 'router', terminal: router }))
    await mount()
    await typeAmount('1')
    await vi.waitFor(() => expect(host.textContent).toContain('700 TKN'))
    expect(m.prepareBestUserPay).toHaveBeenCalled()
    expect(host.textContent).not.toContain('of shop credits')
  })

  it('offers affordable items on request, keeps the typed total and reviews the additional payment', async () => {
    const inventory = inventoryOf({
      hook: COLLECTION, idTarget: COLLECTION, pricingCurrency: 61166, pricingDecimals: 18,
      tiers: [{ ...hat, price: 2n * hat.price, discountPercent: 100 }],
    })
    m.queries.nativeInventory = { ...inventory, data: { ...inventory.data, configFlags: { preventOverspending: false } } }
    m.prepareUserPay = vi.fn(async (_client: unknown, args: { tiers?: unknown }) => ({
      ...PREPARED, metadata: args.tiers ? OTHER_METADATA : PREPARED.metadata,
    })) as never
    await mount()
    await act(async () => cart.registerItem({ tierId: 1, name: 'Hat', image: '/hat.svg' }, COLLECTION))
    await typeAmount('0.0025')
    await waitUntil(() => !!button('Add', false))
    const offer = suggestedList().parentElement!
    expect(button('Add all', false)).toBeUndefined()
    await vi.waitFor(() => expect(offer.textContent).toContain('0.0025 ETH in shop credits you could put toward these:'))
    expect(host.textContent).not.toContain('Paying could also get you')
    expect(host.textContent).not.toContain('of shop credits')
    expect(host.querySelector('[aria-label="Selected NFTs"]')).toBeNull()
    expect(offer.querySelector('li')?.textContent).toContain('2 × Hat')
    expect(offer.querySelector('li')?.textContent).toContain('0.001 ETH each')
    expect(offer.querySelector('li img')?.getAttribute('src')).toBe('/hat.svg')

    expect(host.textContent).not.toContain('Additional project payment')
    expect(cart.count).toBe(0)
    expect(tierCalls().every(args => !args.tiers)).toBe(true)
    expect(wallet.writeContract).not.toHaveBeenCalled()
    const rowAdd = offer.querySelector('li button') as HTMLButtonElement
    expect(rowAdd.textContent).toBe('Add')
    await act(async () => rowAdd.click())
    expect(button('Add', false)).toBeUndefined()
    expect(cart.quantities).toEqual({ 1: 2 })
    const selectedRow = host.querySelector('[aria-label="Hat quantity"]')?.parentElement
    expect(selectedRow?.textContent).toContain('0.001 ETH each')
    expect(amountField().value).toBe('0.0025')
    await waitUntil(() => tierCalls().some(args => !!args.tiers) && !button('Pay').disabled)
    expect(host.querySelector('[aria-label="Selected NFTs"]')?.firstElementChild?.textContent).toBe('and')
    expect(host.textContent).toContain('0.0005 ETH of shop credits')
    expect(tierCalls().at(-1)).toMatchObject({ amount: 25n * 10n ** 14n, tiers: { tierIdsToMint: [1n, 1n] } })
    await click('Pay')
    await vi.waitFor(() => expect(host.querySelector('[data-row="Additional project payment"]')?.textContent).toBe('0.0005 ETH'))
    await confirmReview()
    // The items come with the tokens: no row of their own, and the review gets each line's artwork.
    const [reviewed] = wallet.requestReview.mock.calls.at(-1) as unknown as [{ context: { label: string; lines?: string[]; lineImages?: string[] }[] }]
    expect(reviewed.context.map(row => row.label)).not.toContain('Items')
    expect(reviewed.context.find(row => row.label === 'You get at least')).toMatchObject({ lines: ['2 Hat'], lineImages: ['/hat.svg'] })
    await waitUntil(() => wallet.writeContract.mock.calls.length > 0)
    const [request] = wallet.writeContract.mock.calls[0] as unknown as [{ args: readonly unknown[]; value: bigint }]
    expect(request.args[2]).toBe(25n * 10n ** 14n)
    expect(request.value).toBe(25n * 10n ** 14n)
    expect(request.args[6]).toBe(OTHER_METADATA)
  })

  it('mentions the poster share in both the progress summary and review when buying a community item with a split', async () => {
    const inventory = inventoryOf({
      hook: COLLECTION, idTarget: COLLECTION, pricingCurrency: 61166, pricingDecimals: 18,
      tiers: [{ ...hat, id: 9, category: 100, splitPercent: 250_000_000, price: 5n * 10n ** 15n }],
    })
    m.queries.nativeInventory = { ...inventory, data: { ...inventory.data, configFlags: { preventOverspending: false } } }
    m.queries.shopMedia = { data: { 9: { name: 'Sunset Poster', image: '/hat.svg' } } }
    m.prepareUserPay = vi.fn(async (_client: unknown, args: { tiers?: unknown }) => ({
      ...PREPARED, metadata: args.tiers ? OTHER_METADATA : PREPARED.metadata,
    })) as never
    await mount()
    await act(async () => cart.setQuantity(9, 1, { tierId: 9, name: 'Sunset Poster', image: '/hat.svg' }, COLLECTION))
    await waitUntil(() => tierCalls().some(args => !!args.tiers) && !button('Pay').disabled)
    await click('Pay')
    await vi.waitFor(() => expect(host.querySelector('[data-row="Poster share"]')?.textContent).toBe('25% of the sale goes to the item’s split recipient'))
    await confirmReview()
    const [reviewed] = wallet.requestReview.mock.calls.at(-1) as unknown as [{ context: { label: string; value: string }[] }]
    expect(reviewed.context.find(row => row.label === 'Poster share')?.value).toBe('25% of the sale goes to the item’s split recipient')
  })

  it('keeps a cart-only quote visible as an estimate until the exact mint metadata is prepared', async () => {
    let release!: (value: unknown) => void
    m.prepareUserPay = vi.fn(async (_client: unknown, args: { tiers?: unknown }) =>
      args.tiers ? new Promise(resolve => { release = resolve }) : PREPARED) as never
    await mount()
    await typeAmount('0.002')
    await waitUntil(() => host.textContent?.includes('You get at least700 TKN') === true)
    await click('Add')
    await waitUntil(() => !!release)
    expect(host.textContent).toContain('Updating estimate…700 TKN')
    expect(host.querySelector('[aria-label="Calculating token return"]')).toBeNull()
    expect(host.querySelector('[data-tx-confirm]')).toBeNull()
    expect(wallet.writeContract).not.toHaveBeenCalled()
    await act(async () => release({ ...PREPARED, metadata: OTHER_METADATA, minReturnedTokens: 600n * 10n ** 18n }))
    await waitUntil(() => host.textContent?.includes('You get at least600 TKN') === true)
    expect(host.textContent).toContain('You get at least600 TKN')
    expect(host.textContent).not.toContain('700 TKN')
  })

  it('drops the provisional cart estimate if the beneficiary changes mid-quote', async () => {
    m.prepareUserPay = vi.fn(async (_client: unknown, args: { tiers?: unknown }) =>
      args.tiers ? new Promise(() => {}) : PREPARED) as never
    await mount()
    await typeAmount('0.002')
    await waitUntil(() => host.textContent?.includes('You get at least700 TKN') === true)
    await click('Add')
    expect(host.textContent).toContain('Updating estimate…700 TKN')
    await act(async () => wallet.connect(BOB))
    expect(host.textContent).not.toContain('700 TKN')
    expect(host.querySelector('[aria-label="Selected NFTs"] p')?.textContent).not.toBe('and')
    expect(wallet.writeContract).not.toHaveBeenCalled()
  })

  it('pairs each suggested tier with its artwork and keeps the names readable if an image fails', async () => {
    m.queries.nativeInventory = inventoryOf({
      hook: COLLECTION, idTarget: COLLECTION, pricingCurrency: 61166, pricingDecimals: 18,
      tiers: [hat, { ...hat, id: 2, price: hat.price * 2n }, { ...hat, id: 3, price: hat.price * 4n }],
    })
    m.queries.shopMedia = {
      1: { name: 'Chef Hat', image: '/chef-hat.svg' },
      2: { name: 'Baggies', image: '/baggies.svg' },
      3: { name: 'Alien' },
    }
    await mount()
    await typeAmount('0.007')
    await waitUntil(() => !!button('Add', false))
    expect(suggestedList().parentElement?.textContent).toContain('Paying could also get you')
    expect(host.textContent).not.toContain('in shop credits you could put toward these:')
    const rows = [...suggestedList().querySelectorAll('li')]
    expect(rows).toHaveLength(3)
    for (const [name, image] of [['Chef Hat', '/chef-hat.svg'], ['Baggies', '/baggies.svg']] as const) {
      const row = rows.find(item => item.textContent?.includes(name))!
      expect(row.textContent).toContain(`1 × ${name}`)
      const thumbnail = row.querySelector('img')!
      expect(thumbnail.getAttribute('src')).toBe(image)
      expect(thumbnail.alt).toBe('')
      await act(async () => thumbnail.dispatchEvent(new Event('error')))
      expect(row.querySelector('img')).toBeNull()
      expect(row.textContent).toContain(name)
    }
    expect(rows.find(row => row.textContent?.includes('1 × Alien'))?.querySelector('img')).toBeNull()
    const baggies = rows.find(row => row.textContent?.includes('Baggies'))!
    await act(async () => baggies.querySelector('button')!.click())
    expect(cart.quantities).toEqual({ 2: 1 })
    expect(amountField().value).toBe('0.007')
    const remainingRows = [...suggestedList().querySelectorAll('li')]
    expect(remainingRows).toHaveLength(2)
    expect(remainingRows.some(row => row.textContent?.includes('Baggies'))).toBe(false)
    expect(button('Pay').disabled).toBe(true)
    expect(wallet.writeContract).not.toHaveBeenCalled()
    for (const name of ['Alien', 'Chef Hat']) {
      await act(async () => host.querySelector<HTMLButtonElement>(`[aria-label="Add ${name}"]`)!.click())
    }
    expect(button('Add', false)).toBeUndefined()
    expect(cart.quantities).toEqual({ 1: 1, 2: 1, 3: 1 })
    await waitUntil(() => tierCalls().at(-1)?.tiers !== undefined && !button('Pay').disabled)
    expect(tierCalls().at(-1)).toMatchObject({ tiers: { tierIdsToMint: [1n, 2n, 3n] } })
    expect(amountField().value).toBe('0.007')
  })

  it('reviews only the selected row and the actual remainder of the typed payment', async () => {
    const inventory = inventoryOf({
      hook: COLLECTION, idTarget: COLLECTION, pricingCurrency: 61166, pricingDecimals: 18,
      tiers: [hat, { ...hat, id: 2, price: 2n * hat.price }],
    })
    m.queries.nativeInventory = { ...inventory, data: { ...inventory.data, configFlags: { preventOverspending: false } } }
    await mount()
    await typeAmount('0.0035')
    await vi.waitFor(() => expect(host.textContent).toContain('0.0035 ETH in shop credits you could put toward these:'))
    await click('Add')
    expect(cart.quantities).toEqual({ 1: 1 })
    await vi.waitFor(() => expect(host.textContent).toContain('0.0025 ETH in shop credits you could put toward these:'))
    await waitUntil(() => !button('Pay').disabled)
    const selected = host.querySelector('[aria-label="Selected NFTs"]')!
    expect(selected.firstElementChild?.textContent).toBe('and')
    expect(selected.compareDocumentPosition(suggestedList()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    await click('Pay')
    expect(host.querySelector('[data-row="Additional project payment"]')?.textContent).toBe('0.0025 ETH')
    expect(tierCalls().at(-1)).toMatchObject({ amount: 35n * 10n ** 14n, tiers: { tierIdsToMint: [1n] } })
    expect(wallet.writeContract).not.toHaveBeenCalled()
  })

  it('keeps the selected tier and prices new offers around it when another price changes', async () => {
    const shop = (secondPrice: bigint) => inventoryOf({
      hook: COLLECTION, idTarget: COLLECTION, pricingCurrency: 61166, pricingDecimals: 18,
      tiers: [hat, { ...hat, id: 2, price: secondPrice }],
    })
    m.queries.nativeInventory = shop(2n * hat.price)
    await mount()
    await typeAmount('0.003')
    await waitUntil(() => !!button('Add', false))
    await click('Add')
    expect(cart.quantities).toEqual({ 1: 1 })
    m.queries.nativeInventory = shop(3n * hat.price)
    await rerender()
    expect(suggestedList().querySelector('li')?.textContent).toContain('2 × Item #1')
    expect(cart.quantities).toEqual({ 1: 1 })
    expect(amountField().value).toBe('0.003')
    expect(wallet.writeContract).not.toHaveBeenCalled()
  })

  it('offers extra units within an edited payment after removing one, keeping every retained item', async () => {
    const inventory = inventoryOf({ hook: COLLECTION, idTarget: COLLECTION, pricingCurrency: 61166, pricingDecimals: 18,
      tiers: [hat, { ...hat, id: 2, price: 4n * hat.price }],
    })
    m.queries.nativeInventory = { ...inventory, data: { ...inventory.data, configFlags: { preventOverspending: false } } }
    await mount()
    await typeAmount('0.003')
    await waitUntil(() => !!button('Add', false))
    await click('Add')
    expect(cart.quantities).toEqual({ 1: 3 })
    const remove = host.querySelector<HTMLButtonElement>('[aria-label="Remove one Item #1"]')!
    await act(async () => remove.click())
    expect(cart.quantities).toEqual({ 1: 2 })
    expect(amountField().value).toBe('0.003')
    expect(suggestedList().querySelector('li')?.textContent).toContain('1 × Item #1')
    const addOne = host.querySelector<HTMLButtonElement>('[aria-label="Add one Item #1"]')!
    await act(async () => addOne.click())
    expect(amountField().value).toBe('0.003')
    expect(button('Add', false)).toBeUndefined()
    await act(async () => remove.click())

    // A 0.004 item fits the whole budget, but the two items already chosen have first claim on it.
    await typeAmount('0.0045')
    await waitUntil(() => !!button('Add', false))
    const rows = suggestedList().querySelectorAll('li')
    expect(rows).toHaveLength(1)
    expect(rows[0].textContent).toContain('2 × Item #1')
    expect(cart.quantities).toEqual({ 1: 2 })
    await act(async () => rows[0].querySelector('button')!.click())
    expect(cart.quantities).toEqual({ 1: 4 })
    expect(amountField().value).toBe('0.0045')
    await waitUntil(() => !button('Pay').disabled)
    await click('Pay')
    await vi.waitFor(() => expect(host.querySelector('[data-row="Additional project payment"]')?.textContent).toBe('0.0005 ETH'))
    expect(tierCalls().at(-1)).toMatchObject({ amount: 45n * 10n ** 14n, tiers: { tierIdsToMint: [1n, 1n, 1n, 1n] } })
  })

  it('blocks a typed amount below a manually selected cart and offers items again after clearing it', async () => {
    await mount()
    await chooseHat(1)
    expect(button('Add', false)).toBeUndefined()
    await typeAmount('0.0002')
    await waitUntil(() => host.textContent?.includes('The payment no longer fits these items') ?? false)
    expect(cart.quantities).toEqual({ 1: 1 })
    expect(amountField().value).toBe('0.0002')
    expect(button('Pay').disabled).toBe(true)
    expect(button('Add', false)).toBeUndefined()
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Remove one Hat"]')!.click())
    expect(cart.count).toBe(0)
    expect(amountField().value).toBe('0.0002')
    expect(button('Add', false)).toBeUndefined()
    await typeAmount('0.002')
    await waitUntil(() => !!button('Add', false))
    expect(suggestedList().querySelector('li')?.textContent).toContain('2 × Hat')
    expect(cart.count).toBe(0)
  })

  it('keeps the original budget as a plain payment after removing the last suggested item', async () => {
    m.prepareUserPay = vi.fn(async (_client: unknown, args: { tiers?: unknown }) => ({
      ...PREPARED, metadata: args.tiers ? OTHER_METADATA : PREPARED.metadata,
    })) as never
    await mount()
    await typeAmount('0.001')
    await waitUntil(() => !!button('Add', false))
    await click('Add')
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Remove one Item #1"]')!.click())
    expect(cart.count).toBe(0)
    expect(amountField().value).toBe('0.001')
    expect(suggestedList().querySelector('li')?.textContent).toContain('1 × Item #1')
    await waitUntil(() => !button('Pay').disabled)
    const request = await confirmAndSend()
    expect(request.args[2]).toBe(hat.price)
    expect(request.args[6]).toBe(PREPARED.metadata)
  })

  it('requires a valid typed amount even when credit covers the retained cart', async () => {
    m.queries.payShopCredits = { data: hat.price, isLoading: false }
    await mount()
    await chooseHat(1)
    await typeAmount('oops')
    await waitUntil(() => button('Pay').disabled)
    expect(button('Pay').disabled).toBe(true)
    expect(button('Add', false)).toBeUndefined()
    expect(cart.quantities).toEqual({ 1: 1 })
    await typeAmount('0')
    await waitUntil(() => !button('Pay').disabled)
    expect(button('Pay').disabled).toBe(false)
    expect(wallet.writeContract).not.toHaveBeenCalled()
  })

  it('keeps an accepted amount and blocks payment when the suggested items become more expensive', async () => {
    await mount()
    await typeAmount('0.002')
    await waitUntil(() => !!button('Add', false))
    await click('Add')
    m.queries.nativeInventory = shopOf(COLLECTION, undefined, hat.price * 2n)
    await rerender()
    expect(amountField().value).toBe('0.002')
    expect(host.textContent).toContain('The payment no longer fits these items')
    expect(button('Pay').disabled).toBe(true)
    expect(wallet.writeContract).not.toHaveBeenCalled()
  })

  it('removes a suggestion immediately after a keystroke or loss of the active collection', async () => {
    await mount()
    await typeAmount('0.002')
    await waitUntil(() => !!button('Add', false))
    expect(button('Add')).toBeDefined()
    await typeAmount('0.0001')
    expect(button('Add', false)).toBeUndefined()
    await typeAmount('0.003')
    await waitUntil(() => !!button('Add', false))
    expect(button('Add')).toBeDefined()
    m.queries.payActiveNftHook = activeRead(null)
    await rerender()
    expect(button('Add', false)).toBeUndefined()
    expect(cart.count).toBe(0)
  })

  it('keeps an inactive collection browsable, adds nothing from it, and pays the project without reading it', async () => {
    m.queries.payActiveNftHook = activeRead(null)
    m.resolveActiveHook = resolved(null)
    await mount()
    expect(cardButtons().length).toBeGreaterThan(0)
    expect(cardButtons().every(item => item.disabled)).toBe(true)
    await act(async () => cardButtons().forEach(item => item.click()))
    expect(cart.count).toBe(0)
    expect(host.textContent).toContain(`${UNAVAILABLE} ${NO_MINT}`)
    expect(host.textContent).not.toContain('Clear cart and pay project')

    await typeAmount('1')
    await waitUntil(() => button('Pay', false)?.disabled === false)
    const request = await confirmAndSend()
    expect(request.args[2]).toBe(10n ** 18n)
    expect(request.args[6]).toBe(PREPARED.metadata)
    expect(tierCalls().every(args => args.tiers === undefined)).toBe(true)
    // An ordinary contribution is never held up by the collection read.
    expect(m.resolveActiveHook).not.toHaveBeenCalled()
  })

  it('adds from the active collection, bound to it', async () => {
    await mount()
    expect(cardButtons().some(item => !item.disabled)).toBe(true)
    await act(async () => cardButtons()[0].click())
    expect(cart.count).toBe(1)
    expect(cart.collection).toBe(COLLECTION.toLowerCase())
    await waitUntil(() => tierCalls().some(args => !!args.tiers))
    expect(tierCalls().find(args => args.tiers)!.tiers).toEqual({ metadataIdTarget: COLLECTION, tierIdsToMint: [1n] })
  })

  it('keeps the selected quantity when an inactive collection refresh also reports an empty inventory', async () => {
    await mount()
    await chooseHat(2)
    m.queries.payActiveNftHook = activeRead(null)
    m.queries.nativeInventory = inventoryOf({
      hook: COLLECTION, idTarget: COLLECTION, pricingCurrency: 61166, pricingDecimals: 18, tiers: [],
    })
    await rerender()
    expect(cart.quantities).toEqual({ 1: 2 })
    expect(button('Pay').disabled).toBe(true)
    expect(button('Clear cart and pay project')).toBeDefined()
  })

  it('adds a separately entered amount to the balance while the stranded cart stays selected', async () => {
    await mount()
    await chooseHat(2)
    m.queries.payActiveNftHook = activeRead(null)
    m.queries.payShopRoutes = { data: {}, isLoading: false }
    m.queries.payShopCredits = { isError: true, isLoading: false }
    await rerender()
    const modeSelect = host.querySelector<HTMLSelectElement>('select[aria-label="Payment mode"]')!
    await act(async () => {
      modeSelect.value = 'addbalance'
      modeSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(amountField().value).toBe('')
    await typeAmount('1')
    await waitUntil(() => !button('Add').disabled)
    expect(button('Add').disabled).toBe(false)
    await click('Add')
    await confirmReview()
    await waitUntil(() => wallet.awaits(sentHash(1)))
    expect(wallet.writes()).toEqual([{ functionName: 'addToBalanceOf', account: ALICE }])
    await act(async () => wallet.confirm(sentHash(1)))
    await waitUntil(() => !!button('Done', false))
    await click('Done')
    expect(cart.quantities).toEqual({ 1: 2 })
  })

  it('keeps a cart whose collection stops being active, refuses checkout, and pays the project only after an explicit clear', async () => {
    await mount()
    await chooseHat(2)
    expect(amountField().value).toBe('0.002')

    m.queries.payActiveNftHook = activeRead(null)
    await rerender()
    expect(cart.count).toBe(2)
    expect(cart.items[1].name).toBe('Hat')
    expect(host.textContent).toContain(`${UNAVAILABLE} ${NO_MINT}`)
    expect(host.textContent).toContain('Hat')
    expect(host.textContent).not.toContain('Amount due')
    expect(button('Pay').disabled).toBe(true)
    expect(host.querySelector<HTMLButtonElement>('[aria-label="Add one Hat"]')!.disabled).toBe(true)
    await click('Pay')
    expect(host.querySelector('[data-tx-confirm]')).toBeNull()

    await click('Clear cart and pay project')
    expect(cart.count).toBe(0)
    // The items' total never becomes a plain payment's amount.
    expect(amountField().value).toBe('')
    expect(button('Pay').disabled).toBe(true)
    const before = tierCalls().length
    await typeAmount('1')
    await waitUntil(() => tierCalls().length > before && button('Pay', false)?.disabled === false)
    const request = await confirmAndSend()
    expect(request.args[2]).toBe(10n ** 18n)
    expect(tierCalls().at(-1)!.tiers).toBeUndefined()
  })

  it('offers no way to pay the project from a kept cart while payments are paused', async () => {
    await mount()
    await chooseHat()
    m.queries.payActiveNftHook = activeRead(null)
    m.queries.paySurface = surfaceWith({ pausePay: true })
    await rerender()
    expect(cart.count).toBe(1)
    expect(host.textContent).toContain(UNAVAILABLE)
    expect(host.textContent).not.toContain(NO_MINT)
    expect(host.textContent).not.toContain('Clear cart and pay project')
  })

  it('tells a failed collection read apart from an unavailable one, with a retry, and still takes a plain payment', async () => {
    const refetch = vi.fn()
    m.queries.payActiveNftHook = activeRead(null, { isSuccess: false, isError: true, refetch })
    await mount()
    expect(host.textContent).toContain(`Couldn't check whether NFT purchases are available on ${chainName(1)}.`)
    expect(host.textContent).not.toContain(UNAVAILABLE)
    expect(cardButtons().every(item => item.disabled)).toBe(true)
    await click('Try again')
    expect(refetch).toHaveBeenCalled()
    await typeAmount('1')
    await waitUntil(() => button('Pay', false)?.disabled === false)
    expect(button('Pay').disabled).toBe(false)
  })

  it('adds nothing while the collection read is still unanswered', async () => {
    m.queries.payActiveNftHook = activeRead(null, { data: undefined, isSuccess: false })
    await mount()
    expect(cardButtons().every(item => item.disabled)).toBe(true)
    expect(host.textContent).not.toContain(UNAVAILABLE)
  })

  it('never moves a cart onto a replacement collection that reuses its tier IDs', async () => {
    await mount()
    await chooseHat()
    // The project now sells another collection, active, whose tier 1 is another item.
    m.queries.nativeInventory = shopOf(REPLACEMENT)
    await rerender()
    await settle()
    expect(cart.count).toBe(1)
    expect(cart.collection).toBe(COLLECTION.toLowerCase())
    expect(cart.items[1].name).toBe('Hat')
    expect(host.textContent).toContain(`The items in your cart are no longer sold on ${chainName(1)}.`)
    expect(host.textContent).not.toContain('Amount due')
    expect(button('Pay').disabled).toBe(true)
    expect(cardButtons().every(item => item.disabled)).toBe(true)
    // Neither a background registration nor an add from the replacement touches the chosen item.
    await act(async () => {
      cart.registerItem({ tierId: 1, name: 'Impostor' }, REPLACEMENT)
      cart.setQuantity(1, 5, { tierId: 1, name: 'Impostor' }, REPLACEMENT)
    })
    expect(cart.quantities).toEqual({ 1: 1 })
    expect(cart.items[1].name).toBe('Hat')
    expect(tierCalls().some(args => args.tiers?.metadataIdTarget === REPLACEMENT)).toBe(false)
    expect(wallet.writeContract).not.toHaveBeenCalled()
  })

  it('offers another chain for the items only once that chain is verified to sell them, and chooses nothing there', async () => {
    m.resolveSuckers = async () => [{ peerChainId: 8453, projectId: 42n }]
    await mount([[1, 42], [8453, 42]])
    await chooseHat()
    m.queries.payActiveNftHook = activeRead(null)
    await rerender()
    const offer = `Choose these items on ${chainName(8453)}`
    expect(button(offer, false)).toBeUndefined()

    m.queries.payNftRoutes = { data: [8453] }
    await rerender()
    await click(offer)
    expect(host.querySelector<HTMLSelectElement>('select[aria-label="Chain"]')!.value).toBe('8453')
    // Nothing is carried over by tier ID: the item waits in its own chain's cart.
    expect(cart.quantities).toEqual({ 1: 1 })
    expect(host.textContent).not.toContain('Amount due')
    expect(wallet.writeContract).not.toHaveBeenCalled()
  })

  describe('at the wallet', () => {
    it('wallet-action:pay-a-project reads the active collection from the chain and sends the purchase while it still matches', async () => {
      await mount()
      await chooseHat()
      m.resolveActiveHook = resolved(COLLECTION)
      const request = await confirmAndSend()
      expect(m.resolveActiveHook).toHaveBeenCalled()
      expect((vi.mocked(m.resolveActiveHook!).mock.calls[0] as unknown[])[1]).toEqual({ chainId: 1, projectId: 42n, isRevnet: false })
      expect(request.args[2]).toBe(10n ** 15n)
    })

    it('sends nothing when the active collection changed after the review, whatever the cached read says', async () => {
      await mount()
      await chooseHat()
      await click('Pay')
      await waitUntil(() => !!host.querySelector('[data-tx-confirm]'))
      // The form's cached read still names the reviewed collection; the chain no longer does.
      m.resolveActiveHook = resolved(REPLACEMENT)
      await confirmReview()
      await waitUntil(() => !!dialogError() || wallet.writeContract.mock.calls.length > 0)
      expect(wallet.writeContract).not.toHaveBeenCalled()
      expect(dialogError()).toBe(NFT_COLLECTION_CHANGED_LINE)
      expect(m.resolveActiveHook).toHaveBeenCalled()
      expect(cart.count).toBe(1)
    })

    it('sends nothing when the chain has no active collection any more', async () => {
      await mount()
      await chooseHat()
      await click('Pay')
      await waitUntil(() => !!host.querySelector('[data-tx-confirm]'))
      m.resolveActiveHook = resolved(null)
      await confirmReview()
      await waitUntil(() => !!dialogError() || wallet.writeContract.mock.calls.length > 0)
      expect(wallet.writeContract).not.toHaveBeenCalled()
      expect(dialogError()).toBe(NFT_COLLECTION_CHANGED_LINE)
    })

    it('sends nothing when the last collection read fails', async () => {
      await mount()
      await chooseHat()
      await click('Pay')
      await waitUntil(() => !!host.querySelector('[data-tx-confirm]'))
      m.resolveActiveHook = vi.fn(async () => { throw new Error('rpc unavailable') })
      await confirmReview()
      await waitUntil(() => !!dialogError() || wallet.writeContract.mock.calls.length > 0)
      expect(wallet.writeContract).not.toHaveBeenCalled()
      expect(dialogError()).toBe(NFT_AUTHORITY_UNREAD_LINE)
    })

    describe('paying with an ERC-20', () => {
      const USDC_CURRENCY = 909516616
      beforeEach(() => {
        m.token = 'erc20'
        m.queries.nativeInventory = shopOf(COLLECTION, { currency: USDC_CURRENCY, decimals: 6 }, 1_000_000n)
        m.queries.payShopRoutes = routeFor(USDC, 10n ** 6n)
      })

      it('reads again after the approval confirms, and never sends the payment once the collection changed', async () => {
        await mount()
        await chooseHat()
        m.resolveActiveHook = resolved(COLLECTION)
        await click('Pay')
        await waitUntil(() => !!host.querySelector('[data-tx-confirm]'))
        await confirmReview()
        await waitUntil(() => wallet.awaits(sentHash(1)))
        expect(wallet.writes()).toEqual([{ functionName: 'approve', account: ALICE }])
        // Read from the chain before the approval was asked for.
        expect(m.resolveActiveHook).toHaveBeenCalled()

        m.resolveActiveHook = resolved(REPLACEMENT)
        await act(async () => wallet.confirm(sentHash(1)))
        await waitUntil(() => !!dialogError() || wallet.writes().length > 1)
        expect(wallet.writes()).toEqual([{ functionName: 'approve', account: ALICE }])
        expect(dialogError()).toBe(NFT_COLLECTION_CHANGED_LINE)
        expect(m.resolveActiveHook).toHaveBeenCalled()
      })

      it('never asks for the approval once the collection changed', async () => {
        await mount()
        await chooseHat()
        await click('Pay')
        await waitUntil(() => !!host.querySelector('[data-tx-confirm]'))
        m.resolveActiveHook = resolved(REPLACEMENT)
        await confirmReview()
        await waitUntil(() => !!dialogError() || wallet.writeContract.mock.calls.length > 0)
        expect(wallet.writeContract).not.toHaveBeenCalled()
        expect(dialogError()).toBe(NFT_COLLECTION_CHANGED_LINE)
      })

      it('never asks for the payment signature once the collection changed', async () => {
        const authorization = {
          chainId: 1 as const, token: USDC, spender: TERMINAL, amount: 1_000_000n,
          expiration: 2_000_000_000, nonce: 3, sigDeadline: 2_000_000_000n,
        }
        const data = { kind: 'permit2', needsTokenApproval: false, authorization }
        m.queries.payAuthorization = { data, refetch: vi.fn(async () => ({ data })) }
        // As the real signing does: the panel's own last check runs before the wallet is asked.
        const signed = vi.fn()
        const allowanceReview = Promise.withResolvers<void>()
        permit.sign = vi.fn(async (_authorization: unknown, _account: unknown, lastCheck: () => Promise<void>) => {
          await allowanceReview.promise
          await lastCheck()
          signed()
          return { owner: ALICE, authorization, signature: `0x${'cd'.repeat(65)}` }
        }) as never
        await mount()
        await chooseHat()
        await click('Pay')
        await waitUntil(() => vi.mocked(permit.sign).mock.calls.length > 0)
        expect(permit.sign).toHaveBeenCalledTimes(1)
        m.resolveActiveHook = resolved(REPLACEMENT)
        await act(async () => allowanceReview.resolve())
        await waitUntil(() => !!dialogError() || signed.mock.calls.length > 0)
        expect(m.resolveActiveHook).toHaveBeenCalled()
        expect(signed).not.toHaveBeenCalled()
        expect(wallet.writeContract).not.toHaveBeenCalled()
        expect(dialogError()).toBe(NFT_COLLECTION_CHANGED_LINE)
      })
    })
  })
})
