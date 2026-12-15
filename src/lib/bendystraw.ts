/**
 * Minimal bendystraw client: plain fetch, no client library. Every query lives
 * here, typed by hand — auditable end to end. All queries are V6-only.
 */

import {
  RevnetCoreContracts,
  bendystrawCacheTtl,
  bendystrawProjectRefFilter as projectRefAnd,
  bendystrawProjectRefsFilter as projectRefsFilter,
  bendystrawProjectRefsFilters as projectRefsWheres,
  BendystrawRequestError,
  downsampleTimeSeries,
  matchesBendystrawProjectRef as matchesProjectRef,
  normalizeBendystrawEndpoint,
  requestBendystraw,
  resolveBendystrawNetwork,
  resolveProjectDeployments as resolveSdkProjectDeployments,
  selectBendystrawEndpoint,
  jbV6ContractAddress,
  type BendystrawCachePolicy,
  type BendystrawFilter,
  type BendystrawNetwork,
  type BendystrawProjectRef,
} from '@bananapus/nana-sdk-core'
import {
  compileBendystrawOperation,
  requestPersistedBendystraw,
} from '@bananapus/nana-sdk-core/bendystraw-operations'
import { byChainOrder } from '@/lib/chainDisplay'
import { fillIndexedMetadata, type MetadataLoader } from '@/lib/project-metadata-fill'

type VersionedProjectRef = Required<BendystrawProjectRef>

export function normalizeBendystrawUrl(value: string): string {
  return normalizeBendystrawEndpoint(value.trim())
}

const MAINNET_URL = process.env.BROWSER_BUILD_FIXTURE_ORIGIN
  ? `${process.env.BROWSER_BUILD_FIXTURE_ORIGIN}/graphql`
  : normalizeBendystrawUrl(
      process.env.NEXT_PUBLIC_BENDYSTRAW_URL?.trim() ||
        'https://bendystraw.up.railway.app',
    )
const TESTNET_URL = process.env.BROWSER_BUILD_FIXTURE_ORIGIN
  ? `${process.env.BROWSER_BUILD_FIXTURE_ORIGIN}/graphql`
  : normalizeBendystrawUrl(
      process.env.NEXT_PUBLIC_TESTNET_BENDYSTRAW_URL?.trim() ||
        'https://testnet.bendystraw.xyz',
    )
const IS_DETERMINISTIC_BROWSER =
  process.env.NEXT_PUBLIC_DETERMINISTIC_BROWSER === 'true'

/**
 * Endpoint-routing hint for queries whose variables carry no chainId (e.g.
 * suckerGroup-keyed reads): mirrors the chainId-variable routing in
 * `bendystraw` below. Undefined (unknown chain or no hint) falls back to the
 * default endpoint selection.
 */
export function bendystrawNetworkHint(
  chainId?: number | null,
): BendystrawNetwork | undefined {
  return typeof chainId === 'number'
    ? resolveBendystrawNetwork({ chainId })
    : undefined
}

/**
 * The indexer's own rate limit answer. Thrown from inside the fetch, so the
 * request is not sent again, and carrying the wait the indexer asked for.
 */
export class BendystrawRateLimited extends BendystrawRequestError {
  constructor(readonly asked: string | null) {
    super('Bendystraw request failed (429)', 429)
  }
}

/** How long the browser holds one indexer request back after the relay answered it with 429. */
const RATE_LIMIT_PAUSE_MS = 5_000
/** The requests held, each by its network, operation and variables. */
const rateLimitedUntil = new Map<string, number>()

export async function bendystraw<T>(
  query: string,
  variables: Record<string, unknown>,
  opts: {
    chainId?: number
    network?: BendystrawNetwork
    /** `'no-store'` bypasses Next's fetch cache, which keeps a disk file for every distinct request. */
    policy?: BendystrawCachePolicy | 'no-store'
    /** The caller's: when it aborts, the request under way stops and is not retried, and none is sent after. */
    signal?: AbortSignal
    /** A 429 from the indexer throws `BendystrawRateLimited` at once instead of being asked again. */
    failOnRateLimit?: boolean
    /** For a read an action waits on: it is sent even while the browser holds reads back after a 429. */
    fresh?: boolean
    /** Server reads only: the waits before each retry. `[]` asks once. The SDK's default retries twice. */
    retryDelaysMs?: readonly number[]
  } = {},
): Promise<T> {
  const contract = compileBendystrawOperation(query)
  const network = resolveBendystrawNetwork({
    chainId: opts.chainId,
    defaultNetwork: 'mainnet',
    network: opts.network,
    variables,
  })
  if (typeof window !== 'undefined') {
    // Every visitor shares the relay's budget: a request the relay answered
    // with 429 is not sent again (by a query's own retry, say) until the pause
    // passes. Other requests, and a read an action waits on, are sent.
    const request = `${network}\n${query}\n${JSON.stringify(variables)}`
    const heldUntil = rateLimitedUntil.get(request)
    if (heldUntil !== undefined) {
      if (!opts.fresh && Date.now() < heldUntil) throw new BendystrawRateLimited(null)
      if (Date.now() >= heldUntil) rateLimitedUntil.delete(request)
    }
    try {
      return await requestPersistedBendystraw<T>({
        contract,
        network,
        query,
        signal: opts.signal,
        variables,
      })
    } catch (error) {
      if (error instanceof BendystrawRequestError && error.status === 429) {
        rateLimitedUntil.set(request, Date.now() + RATE_LIMIT_PAUSE_MS)
      }
      throw error
    }
  }
  const cacheOptions =
    opts.policy === 'no-store'
      ? { cache: 'no-store' as const }
      : IS_DETERMINISTIC_BROWSER
        ? { next: { revalidate: 1 } }
        : {
            next: {
              revalidate: bendystrawCacheTtl(opts.policy ?? 'stable') / 1_000,
            },
          }
  return requestBendystraw<T, Record<string, unknown>>(
    selectBendystrawEndpoint(
      { mainnet: MAINNET_URL, testnet: TESTNET_URL },
      {
        chainId: opts.chainId,
        network,
        variables,
      },
    ),
    query,
    variables,
    {
      fetch: async (input, init) => {
        const response = await fetch(input, { ...init, ...cacheOptions })
        if (opts.failOnRateLimit && response.status === 429) {
          await response.body?.cancel()
          throw new BendystrawRateLimited(response.headers.get('retry-after'))
        }
        return response
      },
      operationName: contract.operationName,
      retryDelaysMs: opts.retryDelaysMs,
      signal: opts.signal,
      validateData: (value): value is T => contract.validateData(value),
      validateVariables: contract.validateVariables,
    },
  )
}

export type BsProject = {
  projectId: number
  chainId: number
  version: number
  name: string | null
  logoUri: string | null
  projectTagline: string | null
  volume: string
  volumeUsd: string
  balance: string
  paymentsCount: number
  contributorsCount: number
  createdAt: number
  suckerGroupId: string | null
  token: string | null
  tokenSymbol: string | null
  decimals: number | null
  currency: number | null
  isRevnet: boolean | null
  owner: string | null
  metadataUri: string | null
  /** Accounting contexts the project accepts. Above 1, the raw `balance` and `volume` add unlike tokens. */
  accountingTokenCount?: number | null
  /** Every token's balance at its latest USD rate. 18-dec. */
  balanceUsd?: string | null
  /** The terminal balance per token, each in its own decimals. */
  projectTokenBalances?: { items: BsTokenBalance[] } | null
}

type BsTokenBalance = {
  token: string
  tokenSymbol: string | null
  decimals: number
  balance: string
  /** `balance` at the token's latest indexed USD rate. 18-dec. */
  balanceUsd: string
  /** Payments received in this token, raw in its decimals. Read with the project fields only. */
  volume?: string
}

export type BsSearchProject = BsProject & {
  searchTicker: string | null
}

const PROJECT_FIELDS = `
  projectId chainId version name logoUri projectTagline volume volumeUsd balance
  paymentsCount contributorsCount createdAt suckerGroupId token tokenSymbol
  decimals currency isRevnet owner metadataUri accountingTokenCount balanceUsd
  projectTokenBalances { items { token tokenSymbol decimals balance balanceUsd volume } }
`

const PROJECTS_BY_FILTER_QUERY = `query ProjectsByFilter($where: projectFilter!, $limit: Int!) {
  projects(
    where: $where
    orderBy: "volumeUsd"
    orderDirection: "desc"
    limit: $limit
  ) { items { ${PROJECT_FIELDS} } }
}`

const PARTICIPANTS_BY_FILTER_QUERY = `query ParticipantsByFilter(
  $where: participantFilter!
  $limit: Int!
  $offset: Int!
) {
  participants(
    where: $where
    orderBy: "balance"
    orderDirection: "desc"
    limit: $limit
    offset: $offset
  ) { items { address balance chainId volumeUsd suckerGroupId } totalCount }
}`

export async function getProject(
  chainId: number,
  projectId: number,
  options: { policy?: 'no-store'; signal?: AbortSignal; retryDelaysMs?: readonly number[] } = {},
): Promise<BsProject | null> {
  const data = await bendystraw<{ project: BsProject | null }>(
    `query($chainId: Float!, $projectId: Float!) {
      project(chainId: $chainId, projectId: $projectId, version: 6) { ${PROJECT_FIELDS} }
    }`,
    { chainId, projectId },
    { policy: 'standard', ...options },
  )
  return data.project
}

/** One deployment's indexed payment notice: '' when it has none, null when the indexer has no such project. */
export async function getProjectPayNotice(
  chainId: number,
  projectId: number,
  { signal }: { signal?: AbortSignal } = {},
): Promise<string | null> {
  const data = await bendystraw<{ project: { payDisclosure: string | null } | null }>(
    `query($chainId: Float!, $projectId: Float!) {
      project(chainId: $chainId, projectId: $projectId, version: 6) { payDisclosure }
    }`,
    { chainId, projectId },
    { policy: 'standard', signal },
  )
  return data.project ? (data.project.payDisclosure ?? '').trim() : null
}

export async function searchProjects(
  text: string,
  limit = 24,
): Promise<BsSearchProject[]> {
  const searchText = text.trim().replace(/^\$/, '')
  const numericId = /^\d+$/.test(searchText) ? Number(searchText) : null
  const idFilter: BendystrawFilter | null =
    numericId !== null && Number.isSafeInteger(numericId) && numericId > 0
      ? { projectId: numericId }
      : null
  const searchBranches: BendystrawFilter[] = [
    { name_contains_nocase: searchText },
    ...(idFilter ? [idFilter] : []),
  ]
  const [projectData, tickerData] = await Promise.all([
    bendystraw<{ projects: { items: BsProject[] } }>(
      PROJECTS_BY_FILTER_QUERY,
      { where: { AND: [{ version: 6 }, { OR: searchBranches }] }, limit },
      { policy: 'standard' },
    ),
    bendystraw<{
      deployErc20Events: {
        items: { chainId: number; projectId: number; symbol: string }[]
      }
    }>(
      `query($text: String!) {
        deployErc20Events(
          where: { symbol_contains_nocase: $text, version: 6 }
          limit: 100
        ) {
          items { chainId projectId symbol }
        }
      }`,
      { text: searchText },
      { policy: 'standard' },
    ),
  ])

  const tickerByDeployment = new Map<string, string>()
  for (const event of tickerData.deployErc20Events.items) {
    tickerByDeployment.set(
      `${event.chainId}:${event.projectId}`,
      event.symbol,
    )
  }
  // Bendystraw does not AND sibling fields inside one OR branch, so each
  // ticker deployment becomes an explicit AND group (see getProjectsByRefs).
  const tickerRefs = Array.from(tickerByDeployment.keys()).map(pair => {
    const [chainId, projectId] = pair.split(':').map(Number)
    return { chainId, projectId, version: 6 }
  })
  const tickerWheres = projectRefsWheres(tickerRefs)
  const tickerProjects =
    tickerWheres.length > 0
      ? (
          await Promise.all(
            tickerWheres.map(where =>
              bendystraw<{ projects: { items: BsProject[] } }>(
                PROJECTS_BY_FILTER_QUERY,
                { where, limit },
                { policy: 'standard' },
              ),
            ),
          )
        ).flatMap(page =>
          page.projects.items.filter(project =>
            matchesProjectRef(
              {
                chainId: project.chainId,
                projectId: project.projectId,
                version: project.version,
              },
              tickerRefs,
            ),
          ),
        )
      : []

  const projects = new Map<string, BsProject>()
  for (const project of [...projectData.projects.items, ...tickerProjects]) {
    projects.set(`${project.chainId}:${project.projectId}`, project)
  }
  return Array.from(projects.values())
    .map(project => ({
      ...project,
      searchTicker:
        tickerByDeployment.get(
          `${project.chainId}:${project.projectId}`,
        ) ?? null,
    }))
    .slice(0, limit)
}

/** The token a terminal event moved. Null when the indexer could not tell (valued at 0 USD). */
export type EventToken = {
  token?: string | null
  decimals?: number | null
  /** Null when the indexer could not read the token's symbol. */
  tokenSymbol?: string | null
}

export type BsActivityEvent = {
  id: string
  chainId: number
  projectId: number
  timestamp: number
  from: string
  txHash: string
  payEvent: {
    amount: string
    amountUsd: string | null
    beneficiary: string
    memo: string | null
    newlyIssuedTokenCount: string
    /** Who called the terminal's `pay`. Optional: rows cached before it was selected lack it. */
    caller?: string | null
    /** Set when another project funded this pay as a fee. */
    feeFromProject?: number | string | null
    /** Set when another project funded this pay as a payout split. */
    distributionFromProjectId?: number | string | null
  } & EventToken | null
  cashOutTokensEvent: {
    cashOutCount: string
    reclaimAmount: string
    reclaimAmountUsd: string | null
    beneficiary: string
    /** Whose tokens were cashed out. A sucker's own cash out is the inside of a bridge send. */
    holder?: string
  } & EventToken | null
  /** Tokens queued on a sucker for another chain (`prepare`). */
  bridgeToOutboxEvent?: {
    peerChainId: number
    projectTokenCount: string
    sucker: string
    /** Who called `prepare`: a Safe here, where the activity's `from` is the EOA that executed it. */
    caller: string
  } | null
  projectCreateEvent?: {
    from: string
  } | null
  addToBalanceEvent?: {
    amount: string
    amountUsd: string | null
    from: string
    memo: string | null
  } & EventToken | null
  mintTokensEvent?: {
    beneficiaryTokenCount: string
    beneficiary: string
    caller: string
    from: string
  } | null
  sendPayoutsEvent?: {
    amount: string
    amountPaidOut: string
    amountPaidOutUsd: string | null
    fee?: string
    caller: string
    from: string
  } & EventToken | null
  sendPayoutToSplitEvent?: {
    netAmount?: string
    hook?: string
    caller?: string
    amount: string
    amountUsd: string | null
    beneficiary: string
    splitProjectId: number
    from: string
  } & EventToken | null
  sendReservedTokensToSplitEvent?: {
    tokenCount: string
    beneficiary: string
    splitProjectId: number
    /** The split hook; a Sticky split's splitProjectId is its holder group. Absent from account queries. */
    hook?: string
    from: string
  } | null
  sendReservedTokensToSplitsEvent?: {
    tokenCount: string
    from: string
  } | null
  autoIssueEvent?: {
    beneficiary: string
    count: string
    stageId: string
    from: string
  } | null
  borrowLoanEvent?: {
    borrowAmount: string
    collateral: string
    beneficiary: string
    token: string
    from: string
  } | null
  repayLoanEvent?: {
    repayBorrowAmount: string
    collateralCountToReturn: string
    /** Who called the loans contract: a Safe here, where `from` is the account that executed for it. */
    caller: string
    from: string
  } | null
  liquidateLoanEvent?: {
    borrowAmount: string
    collateral: string
    caller: string
    from: string
  } | null
  mintNftEvent?: {
    hook: string
    tierId: string
    tokenId: string
    beneficiary: string
    totalAmountPaid: string
    from: string
  } | null
  deployErc20Event?: {
    symbol: string
    name: string
    token: string
    from: string
  } | null
  setUriEvent?: {
    uri: string
    caller: string
    from: string
  } | null
  projectTransferEvent?: {
    previousOwner: string
    owner: string
    from: string
  } | null
  operatorPermissionsSetEvent?: {
    account: string
    operator: string
    isRevnetOperator: boolean | null
    caller: string
    from: string
  } | null
  rulesetQueuedEvent?: {
    cycleNumber: number
    caller: string
    from: string
  } | null
  addNftTierEvent?: {
    tierId: string
    price: string
    category: string
    caller: string
    from: string
  } | null
  removeNftTierEvent?: {
    tierId: string
    caller: string
    from: string
  } | null
  swapEvent?: {
    direction: string
    terminalTokenAmount: string
    projectTokenAmount: string
    caller: string
    from: string
  } | null
  buybackPoolEvent?: {
    terminalToken: string
    poolId: string
    caller: string
    from: string
  } | null
  bridgeClaimEvent?: {
    peerChainId: number
    token: string
    beneficiary: string
    projectTokenCount: string
    terminalTokenAmount: string
    caller: string
    from: string
  } | null
}

const PAY_EVENT_FIELDS = 'amount amountUsd beneficiary memo newlyIssuedTokenCount caller feeFromProject distributionFromProjectId token decimals tokenSymbol'

const PAYOUT_SPLIT_FIELDS = 'amount amountUsd netAmount beneficiary splitProjectId hook caller token decimals tokenSymbol'

const ACTIVITY_EVENT_FIELDS = `
  id chainId projectId timestamp from txHash
  payEvent { ${PAY_EVENT_FIELDS} }
  cashOutTokensEvent {
    cashOutCount reclaimAmount reclaimAmountUsd beneficiary holder token decimals tokenSymbol
  }
  bridgeToOutboxEvent { peerChainId projectTokenCount sucker caller }
  projectCreateEvent { from }
  addToBalanceEvent { amount amountUsd memo from token decimals tokenSymbol }
  mintTokensEvent {
    beneficiary beneficiaryTokenCount caller from
  }
  sendPayoutsEvent {
    amount amountPaidOut amountPaidOutUsd fee caller from token decimals tokenSymbol
  }
  sendReservedTokensToSplitsEvent { tokenCount from }
  sendPayoutToSplitEvent {
    ${PAYOUT_SPLIT_FIELDS} from
  }
  sendReservedTokensToSplitEvent {
    tokenCount beneficiary splitProjectId hook from
  }
  autoIssueEvent { beneficiary count stageId from }
  borrowLoanEvent {
    borrowAmount collateral beneficiary token from
  }
  repayLoanEvent {
    repayBorrowAmount collateralCountToReturn caller from
  }
  liquidateLoanEvent { borrowAmount collateral caller from }
  mintNftEvent {
    hook tierId tokenId beneficiary totalAmountPaid from
  }
  deployErc20Event { symbol name token from }
  setUriEvent { uri caller from }
  projectTransferEvent { previousOwner owner from }
  operatorPermissionsSetEvent {
    account operator isRevnetOperator caller from
  }
  rulesetQueuedEvent { cycleNumber caller from }
  addNftTierEvent { tierId price category caller from }
  removeNftTierEvent { tierId caller from }
  swapEvent {
    direction terminalTokenAmount projectTokenAmount caller from
  }
  buybackPoolEvent { terminalToken poolId caller from }
  bridgeClaimEvent {
    peerChainId token beneficiary projectTokenCount
    terminalTokenAmount caller from
  }
`

/** Returns `totalCount` alongside the page: the feed is capped, and the caller offers
 *  "Load more" only if it can tell how much it is holding back. Category filters apply to
 *  what has been LOADED, so a discarded total let a populated category render as empty. */
export async function getProjectActivity(
  suckerGroupId: string,
  limit = 20,
  chainId?: number,
  offset = 0,
  { signal, policy = 'live' }: { signal?: AbortSignal; policy?: 'live' | 'no-store' } = {},
): Promise<{ items: BsActivityEvent[]; totalCount: number }> {
  const page = await getPagedItems<BsActivityEvent>(
    `query($suckerGroupId: String!, $limit: Int!, $offset: Int!) {
      activityEvents(
        where: {
          suckerGroupId: $suckerGroupId
          version: 6
          OR: [
            { payEvent_not: null }
            { cashOutTokensEvent_not: null }
            { bridgeToOutboxEvent_not: null }
            { sendPayoutsEvent_not: null }
            { sendPayoutToSplitEvent_not: null }
            { sendReservedTokensToSplitsEvent_not: null }
            { sendReservedTokensToSplitEvent_not: null }
            { autoIssueEvent_not: null }
            { mintTokensEvent_not: null }
            { borrowLoanEvent_not: null }
            { repayLoanEvent_not: null }
            { liquidateLoanEvent_not: null }
            { mintNftEvent_not: null }
            { deployErc20Event_not: null }
            { projectCreateEvent_not: null }
            { addToBalanceEvent_not: null }
            { setUriEvent_not: null }
            { projectTransferEvent_not: null }
            { rulesetQueuedEvent_not: null }
            { addNftTierEvent_not: null }
            { removeNftTierEvent_not: null }
            { swapEvent_not: null }
            { buybackPoolEvent_not: null }
            { bridgeClaimEvent_not: null }
          ]
        }
        orderBy: "timestamp"
        orderDirection: "desc"
        limit: $limit
        offset: $offset
      ) {
        items { ${ACTIVITY_EVENT_FIELDS} }
        totalCount
      }
    }`,
    'activityEvents',
    { suckerGroupId },
    {
      network: bendystrawNetworkHint(chainId),
      pageSize: limit,
      max: limit,
      startOffset: offset,
      policy,
      signal,
    },
  )
  return page
}

export async function getProjectActivityByProject(
  chainId: number,
  projectId: number,
  limit = 20,
  offset = 0,
  { signal, policy = 'live' }: { signal?: AbortSignal; policy?: 'live' | 'no-store' } = {},
): Promise<{ items: BsActivityEvent[]; totalCount: number }> {
  const page = await getPagedItems<BsActivityEvent>(
    `query($chainId: Int!, $projectId: Int!, $limit: Int!, $offset: Int!) {
      activityEvents(
        where: {
          chainId: $chainId
          projectId: $projectId
          version: 6
          OR: [
            { payEvent_not: null }
            { cashOutTokensEvent_not: null }
            { bridgeToOutboxEvent_not: null }
            { sendPayoutsEvent_not: null }
            { sendPayoutToSplitEvent_not: null }
            { sendReservedTokensToSplitsEvent_not: null }
            { sendReservedTokensToSplitEvent_not: null }
            { autoIssueEvent_not: null }
            { mintTokensEvent_not: null }
            { borrowLoanEvent_not: null }
            { repayLoanEvent_not: null }
            { liquidateLoanEvent_not: null }
            { mintNftEvent_not: null }
            { deployErc20Event_not: null }
            { projectCreateEvent_not: null }
            { addToBalanceEvent_not: null }
            { setUriEvent_not: null }
            { projectTransferEvent_not: null }
            { rulesetQueuedEvent_not: null }
            { addNftTierEvent_not: null }
            { removeNftTierEvent_not: null }
            { swapEvent_not: null }
            { buybackPoolEvent_not: null }
            { bridgeClaimEvent_not: null }
          ]
        }
        orderBy: "timestamp"
        orderDirection: "desc"
        limit: $limit
        offset: $offset
      ) {
        items { ${ACTIVITY_EVENT_FIELDS} }
        totalCount
      }
    }`,
    'activityEvents',
    { chainId, projectId },
    {
      network: bendystrawNetworkHint(chainId),
      pageSize: limit,
      max: limit,
      startOffset: offset,
      policy,
      signal,
    },
  )
  return page
}

/** One shared feed row's events: the project's events in one transaction on one chain. */
export async function getActivityByTx(
  chainId: number,
  txHash: string,
  project: { projectId: number; suckerGroupId: string | null },
  { signal, policy = 'live' }: { signal?: AbortSignal; policy?: 'live' | 'no-store' } = {},
): Promise<BsActivityEvent[]> {
  const data = await bendystraw<{ activityEvents: { items: BsActivityEvent[] } }>(
    `query($chainId: Int!, $txHash: String!, $projectId: Int, $suckerGroupId: String) {
      activityEvents(
        where: { chainId: $chainId, txHash: $txHash, version: 6, projectId: $projectId, suckerGroupId: $suckerGroupId }
        orderBy: "timestamp"
        orderDirection: "desc"
        limit: 50
      ) { items { ${ACTIVITY_EVENT_FIELDS} } }
    }`,
    // A group's peers have their own project ids on other chains, so the group names them.
    { chainId, txHash, ...(project.suckerGroupId ? { suckerGroupId: project.suckerGroupId } : { projectId: project.projectId }) },
    { network: bendystrawNetworkHint(chainId), policy, signal },
  )
  return data.activityEvents.items
}

export type BsFreshActivityEvent = BsActivityEvent & {
  /** One id for a project on every chain it lives on. */
  suckerGroupId: string | null
  project: {
    name: string | null
    logoUri: string | null
    metadataUri: string | null
    tokenSymbol: string | null
    decimals: number | null
  } | null
}

/**
 * The homepage activity rail: latest project-oriented events across ALL V6
 * projects. The nested `project` field gives each event its local identity.
 */
export async function getRecentActivity(
  limit = 12,
  offset = 0,
  loadMetadata?: MetadataLoader,
): Promise<BsFreshActivityEvent[]> {
  const data = await bendystraw<{
    activityEvents: { items: BsFreshActivityEvent[] }
  }>(
    `query($limit: Int!, $offset: Int!) {
      activityEvents(
        where: {
          version: 6
          OR: [
            { payEvent_not: null }
            { cashOutTokensEvent_not: null }
            { bridgeToOutboxEvent_not: null }
            { swapEvent_not: null }
            { sendPayoutsEvent_not: null }
            { sendPayoutToSplitEvent_not: null }
            { rulesetQueuedEvent_not: null }
            { projectCreateEvent_not: null }
            { addToBalanceEvent_not: null }
          ]
        }
        orderBy: "timestamp"
        orderDirection: "desc"
        limit: $limit
        offset: $offset
      ) {
        items {
          ${ACTIVITY_EVENT_FIELDS}
          suckerGroupId
          project { name logoUri metadataUri tokenSymbol decimals }
        }
      }
    }`,
    { limit, offset },
    { policy: 'live' },
  )
  const projects = await fillIndexedMetadata(
    data.activityEvents.items.flatMap(event => (event.project ? [event.project] : [])),
    loadMetadata,
  )
  return data.activityEvents.items.map(event => ({
    ...event,
    project: event.project ? projects.shift()! : event.project,
  }))
}

/**
 * Every indexed revnet-operator candidate, deduplicated and ordered with
 * nonempty permission rows first. Historical rows can retain the operator
 * flag after replacement; security-sensitive callers must live-check every
 * candidate rather than trusting the first indexed row.
 */
const MAX_INDEXED_REVNET_OPERATOR_CANDIDATES = 50

export async function getRevnetOperatorCandidates(
  chainId: number,
  projectId: number,
  { signal, fresh }: { signal?: AbortSignal; fresh?: boolean } = {},
): Promise<string[]> {
  {
    const account = (
      jbV6ContractAddress[RevnetCoreContracts.REVOwner] as Partial<
        Record<number, string>
      >
    )[chainId]
    if (!account) return []
    const page = await getPagedItems<{
      operator: string
      permissions: number[]
    }>(
      `query($chainId: Int!, $projectId: Int!, $account: String!, $limit: Int!, $offset: Int!) {
        permissionHolders(
          where: { chainId: $chainId, projectId: $projectId, account: $account, version: 6 }
          limit: $limit
          offset: $offset
        ) {
          items { operator permissions }
          totalCount
        }
      }`,
      'permissionHolders',
      { chainId, projectId, account },
      {
        pageSize: MAX_INDEXED_REVNET_OPERATOR_CANDIDATES,
        max: MAX_INDEXED_REVNET_OPERATOR_CANDIDATES,
        signal,
        fresh,
      },
    )
    // An incomplete page is not an authoritative candidate set. Let callers
    // use their bounded JBPermissions-history fallback instead of live-
    // checking an attacker-sized collection of stale rotations.
    if (page.totalCount > MAX_INDEXED_REVNET_OPERATOR_CANDIDATES) return []
    const rows = page.items.slice(0, MAX_INDEXED_REVNET_OPERATOR_CANDIDATES)
    const live = rows.filter(r => r.permissions?.length > 0)
    const seen = new Set<string>()
    return [...live, ...rows].flatMap(row => {
      const operator = row.operator?.trim()
      if (!operator) return []
      const key = operator.toLowerCase()
      if (seen.has(key)) return []
      seen.add(key)
      return [operator]
    })
  }
}

/**
 * A revnet's display operator (website parity). Null means the indexer HAS an
 * answer and it is "no operator"; failures still throw. Trust decisions must
 * use `getRevnetOperatorCandidates` and verify them live.
 */
export async function getRevnetOperator(
  chainId: number,
  projectId: number,
  options: { signal?: AbortSignal; fresh?: boolean } = {},
): Promise<string | null> {
  return (await getRevnetOperatorCandidates(chainId, projectId, options))[0] ?? null
}

export type BsParticipant = {
  address: string
  balance: string
  chainId: number
  volumeUsd: string
  /**
   * The group this row was stamped with. When a sucker group is EXTENDED the indexer
   * re-points only a handful of tables and deletes the old group, so a row can still
   * carry a group id that no longer exists — which is why holders are read per chain.
   */
  suckerGroupId: string | null
}

export type BsProjectPayer = {
  chainId: number
  projectId: number
  version: number
  address: string
  defaultAddToBalance: boolean
  defaultBeneficiary: string
  owner: string
  paymentsCount: number
  addToBalanceCount: number
  totalFacilitated: string
  totalFacilitatedUsd: string
  lastUsedAt: number | null
  createdAt: number
}

const PROJECT_PAYERS_QUERY = `query ProjectPayers(
  $where: projectPayerFilter!
  $limit: Int!
  $offset: Int!
) {
  projectPayers(
    where: $where
    orderBy: "totalFacilitatedUsd"
    orderDirection: "desc"
    limit: $limit
    offset: $offset
  ) {
    totalCount
    items {
      chainId projectId version address defaultAddToBalance defaultBeneficiary
      owner paymentsCount addToBalanceCount totalFacilitated
      totalFacilitatedUsd lastUsedAt createdAt
    }
  }
}`

const PROJECT_TICKERS_QUERY = `query ProjectTickers(
  $where: deployErc20EventFilter!
  $limit: Int!
) {
  deployErc20Events(where: $where, limit: $limit) {
    items { chainId projectId symbol }
  }
}`

/**
 * The ERC-20 ticker each deployment issues, keyed `chainId:projectId`.
 *
 * A project row's `tokenSymbol` is the ACCOUNTING context's symbol — what the
 * project is paid IN (see bendystraw ponder.schema.ts, where token/tokenSymbol/
 * decimals/currency sit under an `accountingContext` heading). It must never
 * label a balance of the project's own token, or an ETH-funded project renders
 * its holders' balances as "ETH".
 */
export async function getProjectTickersByRefs(
  refs: VersionedProjectRef[],
): Promise<Map<string, string>> {
  const wheres = projectRefsWheres(refs)
  const tickers = new Map<string, string>()
  if (!wheres.length) return tickers
  const pages = await Promise.all(
    wheres.map(where =>
      bendystraw<{
        deployErc20Events: {
          items: { chainId: number; projectId: number; symbol: string }[]
        }
      }>(PROJECT_TICKERS_QUERY, { where, limit: 200 }, { policy: 'stable' }),
    ),
  )
  for (const page of pages) {
    for (const event of page.deployErc20Events.items) {
      if (!matchesProjectRef(
        { chainId: event.chainId, projectId: event.projectId, version: 6 },
        refs,
      )) continue
      if (event.symbol) tickers.set(`${event.chainId}:${event.projectId}`, event.symbol)
    }
  }
  return tickers
}

/** Indexed payer addresses for exact V6 deployments, defense-in-depth
 * filtered after every bounded Bendystraw query. */
export async function getProjectPayers(
  deployments: readonly [number, number][],
  { signal }: { signal?: AbortSignal } = {},
): Promise<BsProjectPayer[]> {
  const refs = deployments.map(([chainId, projectId]) => ({
    chainId,
    projectId,
    version: 6,
  }))
  const wheres = projectRefsWheres(refs)
  if (!wheres.length) return []
  const pages = await Promise.all(
    wheres.map(where =>
      getPagedItems<BsProjectPayer>(
        PROJECT_PAYERS_QUERY,
        'projectPayers',
        { where },
        {
          pageSize: 250,
          max: Number.POSITIVE_INFINITY,
          network: bendystrawNetworkHint(refs[0]?.chainId),
          policy: 'live',
          signal,
        },
      ),
    ),
  )
  return pages
    .flatMap(page => page.items)
    .filter(row => matchesProjectRef(row, refs))
    .sort((a, b) => {
      try {
        const left = BigInt(String(a.totalFacilitatedUsd).split('.')[0])
        const right = BigInt(String(b.totalFacilitatedUsd).split('.')[0])
        return left === right ? 0 : left > right ? -1 : 1
      } catch {
        return 0
      }
    })
}

function participantPage(
  where: BendystrawFilter,
  limit: number,
  offset: number,
  chainId: number | undefined,
  options: { retryDelaysMs?: readonly number[]; signal?: AbortSignal } = {},
) {
  return bendystraw<{ participants: { items: BsParticipant[]; totalCount: number } }>(
    PARTICIPANTS_BY_FILTER_QUERY,
    { where, limit, offset },
    // Holders change with every payment. Next's data cache serves a stored copy of any age before
    // refreshing it, so a quiet project's next visit showed holders from before its latest payment.
    // The participants route's CDN policy (15 s) is the shared cache.
    { network: bendystrawNetworkHint(chainId), policy: 'no-store', ...options },
  )
}

/** A crawler needs just one bounded page, scoped to the exact V6 deployments even after group extension. */
export async function getShareCardParticipants(refs: VersionedProjectRef[]) {
  const where = { AND: [projectRefsFilter(refs), { balance_gt: '0' }] }
  const result = await participantPage(where, 250, 0, refs[0].chainId, {
    retryDelaysMs: [],
    signal: AbortSignal.timeout(2500),
  })
  return result.participants
}

/**
 * A project's token holders, largest balances first (website/ parity:
 * BENDYSTRAW_PARTICIPANTS queries). Queried by sucker group when one exists
 * so an omnichain holder's per-chain rows all come back — callers aggregate
 * by address — and by chain + project otherwise. Balances are 18-decimal
 * fixed-point strings.
 *
 * On the suckerGroup branch `chainId` is only an endpoint-routing hint
 * (testnet groups live on the testnet indexer); it never filters the group.
 */
export async function getParticipants(
  args:
    | { suckerGroupId: string; chainId?: number; projectId?: undefined }
    | { suckerGroupId?: undefined; chainId: number; projectId: number },
  limit = 1000,
): Promise<{ items: BsParticipant[]; totalCount: number }> {
  const max = Math.max(1, Math.min(1000, limit))
  const pageSize = 250
  const items: BsParticipant[] = []
  let totalCount = 0
  let offset = 0

  const where: BendystrawFilter =
    args.suckerGroupId !== undefined
      ? { suckerGroupId: args.suckerGroupId, version: 6, balance_gt: '0' }
      : {
        AND: [
          projectRefAnd({
            chainId: args.chainId as number,
            projectId: args.projectId as number,
            version: 6,
          }),
          { balance_gt: '0' },
        ],
        }

  while (items.length < max) {
    const pageLimit = Math.min(pageSize, max - items.length)
    const data = await participantPage(where, pageLimit, offset, args.chainId)

    const page = data.participants.items ?? []
    totalCount = data.participants.totalCount ?? totalCount
    items.push(...page)
    if (page.length === 0 || items.length >= totalCount) break
    offset += page.length
  }

  return { items, totalCount: totalCount || items.length }
}

/**
 * A project's holders read PER CHAIN and unioned, rather than by sucker group.
 *
 * The group-keyed read is lossy: extending a sucker group creates a NEW group id, and the
 * indexer re-points only a few tables before deleting the old group — `participant` is not
 * one of them, so every holder who has not transacted since the extension carries a group
 * id that no longer matches and silently disappears from a group-keyed query. Reading each
 * `(chainId, projectId)` deployment directly is not subject to that: those keys never move.
 *
 * `groupExtended` is true when a returned row still carries a superseded group id, which is
 * positive evidence that the OTHER group-keyed panels (price history, settlement queue) are
 * missing their pre-extension rows too. Those tables have no project-keyed equivalent the
 * client can query, so they can only be disclosed, not repaired here.
 */
export async function getParticipantsForRefs(
  refs: readonly { chainId: number; projectId: number }[],
  suckerGroupId: string | null,
  limit = 1000,
): Promise<{
  items: BsParticipant[]
  totalCount: number
  groupExtended: boolean
}> {
  const pages = await Promise.all(
    refs.map(ref =>
      getParticipants({ chainId: ref.chainId, projectId: ref.projectId }, limit),
    ),
  )
  const seen = new Set<string>()
  const items: BsParticipant[] = []
  let totalCount = 0
  for (const page of pages) {
    totalCount += page.totalCount
    for (const row of page.items) {
      const key = `${row.chainId}:${row.address.toLowerCase()}`
      if (seen.has(key)) continue
      seen.add(key)
      items.push(row)
    }
  }
  items.sort((a, b) => {
    const left = BigInt(a.balance)
    const right = BigInt(b.balance)
    return right > left ? 1 : right < left ? -1 : 0
  })
  return {
    items,
    totalCount,
    groupExtended:
      !!suckerGroupId &&
      items.some(row => !!row.suckerGroupId && row.suckerGroupId !== suckerGroupId),
  }
}

export type ShopProjectRef = {
  chainId: number
  projectId: number
}

/** Locate a candidate receipt. The hook's AddTier log is the source of its configuration. */
export async function getShopTierCreationTx(chainId: number, hook: string, tierId: number, signal?: AbortSignal) {
  const data = await bendystraw<{ addNftTierEvents: { items: { txHash: `0x${string}` }[] } }>(
    `query($chainId: Int!, $hook: String!, $tierId: Int!) {
      addNftTierEvents(where: { version: 6, chainId: $chainId, hook: $hook, tierId: $tierId }, limit: 1) {
        items { txHash }
      }
    }`,
    { chainId, hook: hook.toLowerCase(), tierId }, { chainId, signal },
  )
  return data.addNftTierEvents.items[0]?.txHash
}

export type BsShopPurchase = {
  chainId: number
  projectId: number
  timestamp: number
  txHash: string
  beneficiary: string
  tierId: number
  tokenId: string
  totalAmountPaid: string
  hook: string
}

export type BsOwnedShopItem = {
  chainId: number
  projectId: number
  createdAt: number
  mintTx: string
  hook: string
  tokenId: string
  owner: string
  tierId: number
}

type BsOwnedShopItemRow = Omit<BsOwnedShopItem, 'hook'> & {
  /** Bendystraw exposes the scalar hook address through this relation. */
  hook: { address: string } | null
}

export type BsShopRows<T> = {
  items: T[]
  totalCount: number
  /** Retained for API compatibility; complete pagination keeps this false. */
  capped: boolean
  /** Chains whose indexer request failed. Successful chains remain usable. */
  failedChains: number[]
}

const SHOP_ROWS_PAGE_SIZE = 200

/**
 * The shared per-chain scaffold for shop-row queries: paginate each
 * deployment to completion, flag failed chains without losing the
 * successful ones, then merge and sort newest-first by `sortKey`.
 */
async function fetchShopRowsPerChain<Row, Item>(
  projects: ShopProjectRef[],
  fetchPage: (
    project: ShopProjectRef,
    limit: number,
    offset: number,
  ) => Promise<{ items: Row[]; totalCount: number } | undefined>,
  mapRow: (row: Row, project: ShopProjectRef) => Item[],
  sortKey: (item: Item) => number,
): Promise<BsShopRows<Item>> {
  const perChain = await Promise.all(
    projects.map(async project => {
      const items: Item[] = []
      let totalCount = 0
      let offset = 0
      let failed = false

      try {
        while (offset < totalCount || offset === 0) {
          const data = await fetchPage(project, SHOP_ROWS_PAGE_SIZE, offset)
          const page = data?.items ?? []
          totalCount = data?.totalCount ?? totalCount
          items.push(...page.flatMap(row => mapRow(row, project)))
          offset += page.length
          if (page.length === 0 || offset >= totalCount) break
        }
      } catch {
        failed = true
      }

      return { project, items, totalCount, failed }
    }),
  )

  const items = perChain
    .flatMap(result => result.items)
    .sort((a, b) => sortKey(b) - sortKey(a))
  return {
    items,
    totalCount: perChain.reduce((sum, result) => sum + result.totalCount, 0),
    capped: false,
    failedChains: perChain
      .filter(result => result.failed)
      .map(result => result.project.chainId),
  }
}

/**
 * Store-item purchases across linked deployments. Project IDs are paired to
 * their own chains: linked projects are not assumed to share an ID.
 */
export async function getShopPurchases(
  projects: ShopProjectRef[],
): Promise<BsShopRows<BsShopPurchase>> {
  return fetchShopRowsPerChain<BsShopPurchase, BsShopPurchase>(
    projects,
    async (project, limit, offset) => {
      const data = await bendystraw<{
        mintNftEvents: { items: BsShopPurchase[]; totalCount: number }
      }>(
        `query($projectId: Int!, $chainId: Int!, $limit: Int!, $offset: Int!) {
          mintNftEvents(
            where: { projectId: $projectId, chainId: $chainId, version: 6 }
            orderBy: "timestamp"
            orderDirection: "desc"
            limit: $limit
            offset: $offset
          ) {
            totalCount
            items {
              chainId projectId timestamp txHash beneficiary tierId tokenId
              totalAmountPaid hook
            }
          }
        }`,
        { ...project, limit, offset },
        { policy: 'live' },
      )
      return data.mintNftEvents
    },
    (row, project) => {
      // The query constrains this exact pair, but retain that identity
      // check at the trust boundary. Never reinterpret a missing or
      // mismatched row as the requested deployment.
      if (
        Number(row.chainId) !== project.chainId ||
        Number(row.projectId) !== project.projectId
      ) {
        return []
      }
      return [
        {
          ...row,
          chainId: project.chainId,
          projectId: project.projectId,
          timestamp: Number(row.timestamp),
          tierId: Number(row.tierId),
          tokenId: String(row.tokenId),
          totalAmountPaid: String(row.totalAmountPaid),
        },
      ]
    },
    item => item.timestamp,
  )
}

/**
 * The connected account's currently indexed NFT holdings for this project's
 * linked deployments. The caller still verifies ownerOf onchain before a
 * redemption is offered or sent.
 */
export async function getOwnedShopItems(
  projects: ShopProjectRef[],
  owner: string,
): Promise<BsShopRows<BsOwnedShopItem>> {
  const normalizedOwner = owner.toLowerCase()
  return fetchShopRowsPerChain<BsOwnedShopItemRow, BsOwnedShopItem>(
    projects,
    async (project, limit, offset) => {
      const data = await bendystraw<{
        nfts: { items: BsOwnedShopItemRow[]; totalCount: number }
      }>(
        `query($projectId: Int!, $chainId: Int!, $owner: String!, $limit: Int!, $offset: Int!) {
          nfts(
            where: {
              projectId: $projectId
              chainId: $chainId
              version: 6
              owner: $owner
            }
            orderBy: "createdAt"
            orderDirection: "desc"
            limit: $limit
            offset: $offset
          ) {
            totalCount
            items {
              chainId projectId createdAt mintTx tokenId owner tierId
              hook { address }
            }
          }
        }`,
        { ...project, owner: normalizedOwner, limit, offset },
        { policy: 'live' },
      )
      return data.nfts
    },
    (row, project) => {
      const hook = row.hook?.address
      if (
        !hook ||
        Number(row.chainId) !== project.chainId ||
        Number(row.projectId) !== project.projectId
      ) {
        return []
      }
      return [
        {
          ...row,
          chainId: project.chainId,
          projectId: project.projectId,
          createdAt: Number(row.createdAt),
          hook,
          tierId: Number(row.tierId),
          tokenId: String(row.tokenId),
          owner: String(row.owner).toLowerCase(),
        },
      ]
    },
    item => item.createdAt,
  )
}

export async function getSuckerGroupProjects(
  suckerGroupId: string,
  chainId?: number,
  options: { policy?: 'no-store'; signal?: AbortSignal; retryDelaysMs?: readonly number[] } = {},
): Promise<BsProject[]> {
  // A sucker group spans one row per chain per version, so 10 truncated real groups — and the
  // members that fell off vanished from project-page siblings, the wallet's cross-chain
  // balances and /api/search chain badges, with nothing to say they had.
  const data = await bendystraw<{
    suckerGroup: { projects: { items: BsProject[] } } | null
  }>(
    `query($id: String!) {
      suckerGroup(id: $id) {
        projects(limit: 100) { items { ${PROJECT_FIELDS} } }
      }
    }`,
    { id: suckerGroupId },
    {
      network: bendystrawNetworkHint(chainId),
      policy: 'stable',
      ...options,
    },
  )
  return data.suckerGroup?.projects.items ?? []
}

/** A linked project must itself occur in the returned versioned group records. */
export function projectGroupIsIncomplete(
  project: Pick<BsProject, 'chainId' | 'projectId' | 'version' | 'suckerGroupId'>,
  members: BsProject[],
): boolean {
  return !!project.suckerGroupId && !members.some(member => matchesProjectRef(member, [project]))
}

/** The project's verified deployments, in display order. The SDK returns them by chain ID. */
export function resolveProjectDeployments<T extends Parameters<typeof resolveSdkProjectDeployments>[0]>(
  home: T,
  members: readonly T[],
): T[] {
  return resolveSdkProjectDeployments(home, members).sort((a, b) => byChainOrder(a.chainId, b.chainId))
}

/**
 * Sum indexed payments over the same verified deployment set used for the
 * project page's cross-chain volume.
 */
export function projectGroupPaymentsCount(
  deployments: readonly Pick<BsProject, 'paymentsCount'>[],
): number {
  return deployments.reduce((total, row) => {
    const count = Number(row.paymentsCount)
    return total + (Number.isSafeInteger(count) && count > 0 ? count : 0)
  }, 0)
}

/**
 * The single accounting-token kind a verified deployment set agrees on, or
 * null when the chains account in different tokens (or the kind is unknown).
 * Kind means symbol + decimals: canonical stablecoin deployments differ by
 * address per chain but denominate amounts identically, so addresses do not
 * disqualify a group. A deployment that accepts more than one token has no
 * single kind.
 */
export function suckerGroupAccountingToken(
  deployments: readonly BsProject[],
): { symbol: string; decimals: number } | null {
  const [first] = deployments
  if (!first?.tokenSymbol || first.decimals == null) return null
  return deployments.every(
    row =>
      (row.accountingTokenCount ?? 1) <= 1 &&
      row.tokenSymbol === first.tokenSymbol &&
      row.decimals === first.decimals,
  )
    ? { symbol: first.tokenSymbol, decimals: first.decimals }
    : null
}

/**
 * What each deployment raised: USD always, and the raw amount in each token it
 * was paid in. The project's own `volume` adds every token together, so above
 * one token the per-token rows are read instead.
 */
export function raisedByChainRows(
  deployments: readonly Pick<
    BsProject,
    | 'chainId'
    | 'volumeUsd'
    | 'volume'
    | 'tokenSymbol'
    | 'decimals'
    | 'accountingTokenCount'
    | 'projectTokenBalances'
  >[],
) {
  return deployments.map(row => ({
    chainId: row.chainId,
    usd: row.volumeUsd || '0',
    tokens: (row.accountingTokenCount ?? 1) <= 1
      ? row.tokenSymbol && row.decimals != null
        ? [{ volume: row.volume || '0', symbol: row.tokenSymbol, decimals: row.decimals }]
        : []
      : (row.projectTokenBalances?.items ?? []).flatMap(token =>
          token.volume && BigInt(token.volume) !== 0n
            ? [{ volume: token.volume, symbol: token.tokenSymbol ?? 'tokens', decimals: token.decimals }]
            : []),
  }))
}

export type BsPriceMoment = {
  timestamp: number
  balance: string
  volume: string
  /** Cumulative payment volume valued in USD at each payment's own time —
   *  correct even across accounting-context switches. 18-dec fixed point. */
  volumeUsd: string
  /** Every token's balance at this moment, each valued at the rate indexed
   *  when it last moved, summed. 18-dec. */
  balanceUsd: string
  tokenSupply: string
  /** 18-dec USD per one whole accounting token, as of THIS moment's block.
   *  Null for a moment the indexer could not value. */
  accountingTokenUsdRate?: string | null
}

export type BsAddToBalance = {
  suckerGroupId: string
  timestamp: number
  amount: string
  /** The addition valued in USD at its own block. 18-dec fixed point. */
  amountUsd: string
}

/**
 * Every `addToBalance` across V6, oldest first.
 *
 * A project's indexed `volume` counts payments only, so funds added straight to
 * a terminal — grants, returned payouts, repaid loans — never appear in it even
 * though they are money that passed through. Without them a treasury can hold
 * more than it ever reports receiving.
 */
export async function getAddToBalanceInflows(): Promise<BsAddToBalance[]> {
  const page = await getPagedItems<BsAddToBalance>(
    ADD_TO_BALANCE_QUERY,
    'addToBalanceEvents',
    {},
    { max: 20_000, policy: 'stable' },
  )
  return page.items
}

export async function getSuckerGroupAddToBalance(
  suckerGroupId: string,
  { signal }: { signal?: AbortSignal } = {},
): Promise<BsAddToBalance[]> {
  const page = await getPagedItems<BsAddToBalance>(
    GROUP_ADD_TO_BALANCE_QUERY,
    'addToBalanceEvents',
    { suckerGroupId },
    { max: Number.POSITIVE_INFINITY, policy: 'stable', signal },
  )
  return page.items
}

export async function getSuckerGroupMoments(
  suckerGroupId: string,
  { signal }: { signal?: AbortSignal } = {},
): Promise<BsPriceMoment[]> {
  const page = await getPagedItems<BsPriceMoment>(
    MOMENTS_QUERY,
    'suckerGroupMoments',
    { suckerGroupId },
    { max: Number.POSITIVE_INFINITY, policy: 'stable', signal },
  )
  return page.items
}

export type BsTokenBalanceRow = BsTokenBalance & { chainId: number; projectId: number }

/** Every V6 project's terminal balance per token, as it stands. */
export async function getProjectTokenBalances(): Promise<BsTokenBalanceRow[]> {
  const page = await getPagedItems<BsTokenBalanceRow>(
    TOKEN_BALANCES_QUERY,
    'projectTokenBalances',
    {},
    { max: Number.POSITIVE_INFINITY, policy: 'stable' },
  )
  return page.items
}

export type BsTokenBalanceMoment = {
  chainId: number
  projectId: number
  token: string
  decimals: number
  balance: string
  timestamp: number
  /** 18-dec USD per one whole token at this moment's block. Null when unvalued. */
  tokenUsdRate: string | null
}

/** Every V6 project's per-token balance changes, oldest first. */
export async function getProjectTokenBalanceMoments(): Promise<BsTokenBalanceMoment[]> {
  const page = await getPagedItems<BsTokenBalanceMoment>(
    TOKEN_BALANCE_MOMENTS_QUERY,
    'projectTokenBalanceMoments',
    {},
    { max: Number.POSITIVE_INFINITY, policy: 'stable' },
  )
  return page.items
}

/**
 * The named deployments' per-token balance changes, oldest first. One exact
 * query per deployment, each with its own page count.
 */
export async function getDeploymentTokenBalanceMoments(
  deployments: readonly (readonly [number, number])[],
  { signal }: { signal?: AbortSignal } = {},
): Promise<BsTokenBalanceMoment[]> {
  const pages = await Promise.all(
    deployments.map(([chainId, projectId]) =>
      getPagedItems<BsTokenBalanceMoment>(
        DEPLOYMENT_TOKEN_BALANCE_MOMENTS_QUERY,
        'projectTokenBalanceMoments',
        { chainId, projectId },
        { max: Number.POSITIVE_INFINITY, policy: 'stable', signal },
      ),
    ),
  )
  return pages.flatMap(page => page.items).sort((a, b) => a.timestamp - b.timestamp)
}

export type BsTokenUsdRate = {
  timestamp: number
  /** 18-dec USD per one whole token at that moment's block. */
  tokenUsdRate: string | null
}

/** One deployment's indexed USD rates for one of its tokens, oldest first. */
export async function getTokenUsdRates(
  { chainId, projectId, token }: { chainId: number; projectId: number; token: string },
  { signal }: { signal?: AbortSignal } = {},
): Promise<BsTokenUsdRate[]> {
  const page = await getPagedItems<BsTokenUsdRate>(
    TOKEN_USD_RATES_QUERY,
    'projectTokenBalanceMoments',
    { chainId, projectId, token: token.toLowerCase() },
    { max: Number.POSITIVE_INFINITY, policy: 'stable', signal },
  )
  return page.items
}

export type BsGroupVolumeMoment = {
  suckerGroupId: string
  timestamp: number
  /** Cumulative payment volume, each payment valued in USD at its own time. 18-dec. */
  volumeUsd: string
}

/** Every V6 sucker group's volume changes, oldest first. */
export async function getGroupVolumeMoments(): Promise<BsGroupVolumeMoment[]> {
  const page = await getPagedItems<BsGroupVolumeMoment>(
    GROUP_VOLUME_MOMENTS_QUERY,
    'suckerGroupMoments',
    {},
    { max: Number.POSITIVE_INFINITY, policy: 'stable' },
  )
  return page.items
}

type BsSwapEvent = {
  timestamp: number
  direction: string
  terminalTokenAmount: string
  projectTokenAmount: string
  poolId: string
  chainId: number
  sqrtPriceX96: string | null
  projectTokenIsCurrency0: boolean | null
  /** 18-dec USD per one whole accounting token, as of THIS swap's block. Null
   *  for a swap the indexer could not value, and absent on rows read by the
   *  pre-sqrtPriceX96 compatibility document below, which does not select it. */
  accountingTokenUsdRate?: string | null
}

type BsBuybackPoolEvent = {
  timestamp: number
  poolId: string
  chainId: number
  initialSqrtPriceX96: string | null
  projectTokenIsCurrency0: boolean | null
}

export type BsRevnetPriceHistory = {
  moments: BsPriceMoment[]
  swaps: BsSwapEvent[]
  pools: BsBuybackPoolEvent[]
  sourceCounts: {
    moments: number
    swaps: number
    pools: number
  }
  sampled: boolean
}

/**
 * Paginate one `{ items, totalCount }` bendystraw list to completion, up to
 * `max` rows in `pageSize` pages. The query must accept `$limit`/`$offset`
 * and expose the list under `field`.
 */
export async function getPagedItems<T>(
  query: string,
  field: string,
  variables: Record<string, unknown>,
  {
    pageSize = 1_000,
    max = Number.POSITIVE_INFINITY,
    startOffset = 0,
    network,
    policy = 'standard',
    signal,
    fresh,
  }: {
    pageSize?: number
    max?: number
    /**
     * Row index the run starts at. `offset` inside `variables` is IGNORED — this function
     * owns paging — so a caller resuming after a first page must say so here. Without it
     * every "load more" re-fetched rows [0, limit) forever.
     */
    startOffset?: number
    network?: BendystrawNetwork
    policy?: BendystrawCachePolicy | 'no-store'
    /** The caller's, for every page's request. */
    signal?: AbortSignal
    /** Passed to every page's request: see `bendystraw`. */
    fresh?: boolean
  } = {},
): Promise<{ items: T[]; totalCount: number }> {
  const items: T[] = []
  let totalCount = 0

  while (items.length < max) {
    const pageLimit = Math.min(pageSize, max - items.length)
    const data = await bendystraw<
      Record<string, { items: T[]; totalCount: number }>
    >(
      query,
      { ...variables, limit: pageLimit, offset: startOffset + items.length },
      { network, policy, signal, fresh },
    )
    const page = data[field]?.items ?? []
    totalCount = data[field]?.totalCount ?? totalCount
    items.push(...page)
    if (page.length === 0 || startOffset + items.length >= totalCount) {
      break
    }
  }

  return { items, totalCount: totalCount || startOffset + items.length }
}

/**
 * Real indexed cash-out inputs, pool registration prices, and exact post-swap
 * spots for a revnet. Consumers apply the project's decimals and filter to the
 * currently resolved pool; no values are projected beyond the last event.
 */
// Written out in full rather than built by interpolation: every document here is parsed and
// validated against the live schema by scripts/check-bendystraw-schema.mjs, and a document
// assembled at runtime cannot be.
const ADD_TO_BALANCE_QUERY = `query($limit: Int!, $offset: Int!) {
  addToBalanceEvents(
    where: { version: 6 }
    orderBy: "timestamp"
    orderDirection: "asc"
    limit: $limit
    offset: $offset
  ) {
    items { suckerGroupId timestamp amount amountUsd }
    totalCount
  }
}`

const GROUP_ADD_TO_BALANCE_QUERY = `query($suckerGroupId: String!, $limit: Int!, $offset: Int!) {
  addToBalanceEvents(
    where: { version: 6, suckerGroupId: $suckerGroupId }
    orderBy: "timestamp"
    orderDirection: "asc"
    limit: $limit
    offset: $offset
  ) {
    items { suckerGroupId timestamp amount amountUsd }
    totalCount
  }
}`

const TOKEN_BALANCES_QUERY = `query($limit: Int!, $offset: Int!) {
  projectTokenBalances(
    where: { version: 6 }
    limit: $limit
    offset: $offset
  ) {
    items { chainId projectId token tokenSymbol decimals balance balanceUsd }
    totalCount
  }
}`

const TOKEN_BALANCE_MOMENTS_QUERY = `query($limit: Int!, $offset: Int!) {
  projectTokenBalanceMoments(
    where: { version: 6 }
    orderBy: "timestamp"
    orderDirection: "asc"
    limit: $limit
    offset: $offset
  ) {
    items { chainId projectId token decimals balance timestamp tokenUsdRate }
    totalCount
  }
}`

const DEPLOYMENT_TOKEN_BALANCE_MOMENTS_QUERY = `query($chainId: Int!, $projectId: Int!, $limit: Int!, $offset: Int!) {
  projectTokenBalanceMoments(
    where: { chainId: $chainId, projectId: $projectId, version: 6 }
    orderBy: "timestamp"
    orderDirection: "asc"
    limit: $limit
    offset: $offset
  ) {
    items { chainId projectId token decimals balance timestamp tokenUsdRate }
    totalCount
  }
}`

const TOKEN_USD_RATES_QUERY = `query($chainId: Int!, $projectId: Int!, $token: String!, $limit: Int!, $offset: Int!) {
  projectTokenBalanceMoments(
    where: { chainId: $chainId, projectId: $projectId, token: $token, version: 6 }
    orderBy: "timestamp"
    orderDirection: "asc"
    limit: $limit
    offset: $offset
  ) {
    items { timestamp tokenUsdRate }
    totalCount
  }
}`

const GROUP_VOLUME_MOMENTS_QUERY = `query($limit: Int!, $offset: Int!) {
  suckerGroupMoments(
    where: { version: 6 }
    orderBy: "timestamp"
    orderDirection: "asc"
    limit: $limit
    offset: $offset
  ) {
    items { suckerGroupId timestamp volumeUsd }
    totalCount
  }
}`

const MOMENTS_QUERY = `query($suckerGroupId: String!, $limit: Int!, $offset: Int!) {
  suckerGroupMoments(
    where: { suckerGroupId: $suckerGroupId, version: 6 }
    orderBy: "timestamp"
    orderDirection: "asc"
    limit: $limit
    offset: $offset
  ) {
    items { timestamp balance volume volumeUsd balanceUsd tokenSupply accountingTokenUsdRate }
    totalCount
  }
}`

const SWAPS_QUERY = `query($suckerGroupId: String!, $limit: Int!, $offset: Int!) {
  swapEvents(
    where: { suckerGroupId: $suckerGroupId, version: 6 }
    orderBy: "timestamp"
    orderDirection: "asc"
    limit: $limit
    offset: $offset
  ) {
    items {
      timestamp direction terminalTokenAmount projectTokenAmount
      poolId chainId sqrtPriceX96 projectTokenIsCurrency0 accountingTokenUsdRate
    }
    totalCount
  }
}`

/**
 * Fields/lists that only a pre-upgrade indexer lacks. Anything else — a
 * timeout, a 5xx, a transport abort — is a real failure and must surface.
 */
const MARKET_SCHEMA_FIELDS = [
  'sqrtPriceX96',
  'projectTokenIsCurrency0',
  'buybackPoolEvents',
  'initialSqrtPriceX96',
]

function isMissingMarketSchemaError(reason: unknown): boolean {
  const message = reason instanceof Error ? reason.message : String(reason)
  return MARKET_SCHEMA_FIELDS.some(field => message.includes(field))
}

export async function getRevnetPriceHistory(
  suckerGroupId: string,
  /** `chainId` is an endpoint-routing hint only (testnet groups live on the
   *  testnet indexer); it never filters the group. */
  { chainId }: { chainId?: number } = {},
): Promise<BsRevnetPriceHistory> {
  const network = bendystrawNetworkHint(chainId)
  const momentsPromise = getPagedItems<BsPriceMoment>(
    MOMENTS_QUERY,
    'suckerGroupMoments',
    { suckerGroupId },
    { max: Number.POSITIVE_INFINITY, network, policy: 'live' },
  )

  const enhancedSwaps = () => getPagedItems<BsSwapEvent>(
    SWAPS_QUERY,
    'swapEvents',
    { suckerGroupId },
    { max: Number.POSITIVE_INFINITY, network, policy: 'live' },
  )

  const pools = () => getPagedItems<BsBuybackPoolEvent>(
    `query($suckerGroupId: String!, $limit: Int!, $offset: Int!) {
      buybackPoolEvents(
        where: { suckerGroupId: $suckerGroupId, version: 6 }
        orderBy: "timestamp"
        orderDirection: "asc"
        limit: $limit
        offset: $offset
      ) {
        items {
          timestamp poolId chainId initialSqrtPriceX96
          projectTokenIsCurrency0
        }
        totalCount
      }
    }`,
    'buybackPoolEvents',
    { suckerGroupId },
    { max: Number.POSITIVE_INFINITY, network, policy: 'live' },
  )

  const marketPromise = Promise.all([enhancedSwaps(), pools()])
    .then(([swaps, poolEvents]) => ({ swaps, pools: poolEvents }))
    .catch(async reason => {
      // Preserve the existing average-price series if a frontend deployment
      // reaches production before Bendystraw's additive schema fields — but
      // ONLY for that. Catching everything let a transient indexer failure
      // silently drop the pool-price line with no error state, so the chart
      // looked complete while missing a whole series.
      if (!isMissingMarketSchemaError(reason)) throw reason
      const swaps = await getPagedItems<BsSwapEvent>(
        `query($suckerGroupId: String!, $limit: Int!, $offset: Int!) {
          swapEvents(
            where: { suckerGroupId: $suckerGroupId, version: 6 }
            orderBy: "timestamp"
            orderDirection: "asc"
            limit: $limit
            offset: $offset
          ) {
            items {
              timestamp direction terminalTokenAmount projectTokenAmount
              poolId chainId
            }
            totalCount
          }
        }`,
        'swapEvents',
        { suckerGroupId },
        { max: Number.POSITIVE_INFINITY, network, policy: 'live' },
      )
      return {
        swaps,
        pools: { items: [], totalCount: 0 },
      }
    })

  const [momentsPage, market] = await Promise.all([
    momentsPromise,
    marketPromise,
  ])
  const moments = downsampleTimeSeries(
    momentsPage.items,
    3_000,
    row => row.timestamp,
    row =>
      BigInt(row.tokenSupply) === 0n
        ? 0
        : Number(row.balanceUsd) / Number(row.tokenSupply),
  )
  const swaps = downsampleTimeSeries(
    market.swaps.items,
    3_000,
    row => row.timestamp,
    row =>
      BigInt(row.projectTokenAmount) === 0n
        ? 0
        : Number(row.terminalTokenAmount) / Number(row.projectTokenAmount),
  )
  const poolEvents = downsampleTimeSeries(
    market.pools.items,
    3_000,
    row => row.timestamp,
    row => Number(row.initialSqrtPriceX96 ?? 0),
  )
  const sourceCounts = {
    moments: momentsPage.totalCount,
    swaps: market.swaps.totalCount,
    pools: market.pools.totalCount,
  }

  return {
    moments,
    swaps,
    pools: poolEvents,
    sourceCounts,
    sampled:
      moments.length < sourceCounts.moments ||
      swaps.length < sourceCounts.swaps ||
      poolEvents.length < sourceCounts.pools,
  }
}

export type BsPermissionHolder = {
  /** Chain where this grant exists. */
  chainId: number
  /** The account that granted the permissions (usually the project owner). */
  account: string
  /** The operator holding the permissions. */
  operator: string
  /** JBPermissionIds the operator holds (see JBPermissionIdsV6). */
  permissions: number[]
  /** Bendystraw's marker for the active revnet operator grant. */
  isRevnetOperator: boolean
  /**
   * Scoped to JBPermissions.WILDCARD_PROJECT_ID (0) rather than to this
   * project. Wildcard grants act on every project the granting account owns
   * and `hasPermission` honors them, so they confer power here while carrying
   * a different project id — a project-scoped query never returns them.
   */
  wildcard?: boolean
}

/**
 * Every operator holding live permissions for a project (same table
 * getRevnetOperator reads, without the revnet filter). Revoked rows
 * (empty permission sets) are dropped.
 */
async function getPermissionHolders(
  chainId: number,
  projectId: number,
  signal?: AbortSignal,
): Promise<BsPermissionHolder[]> {
  const page = await getPagedItems<BsPermissionHolder>(
    `query($chainId: Int!, $projectId: Int!, $limit: Int!, $offset: Int!) {
        permissionHolders(
          where: { chainId: $chainId, projectId: $projectId, version: 6 }
          limit: $limit
          offset: $offset
        ) {
          items { chainId account operator permissions isRevnetOperator }
          totalCount
        }
      }`,
    'permissionHolders',
    { chainId, projectId },
    { pageSize: 200, max: Number.POSITIVE_INFINITY, signal },
  )
  return page.items.filter(row => (row.permissions?.length ?? 0) > 0)
}

/**
 * Every live grant across an omnichain project, including deployments whose
 * local project id differs. Most sucker groups share an id, but imported or
 * migrated projects are not required to do so.
 */
export type BsAccountActivityEvent = BsActivityEvent & {
  /** Protocol version the event was indexed under (4, 5, or 6). */
  version: number
  project: {
    name: string | null
    logoUri: string | null
    tokenSymbol: string | null
    decimals: number | null
  } | null
}

/**
 * activityEvents can only be filtered by `from` (the transaction sender):
 * beneficiary lives on the per-type event tables. Events where the account is
 * only the beneficiary — payments to them, mints, split receipts — are read
 * from those tables directly and re-wrapped into activity-shaped rows. Each
 * source lists the fields its activity sub-object carries.
 */
const BENEFICIARY_EVENT_SOURCES = [
  {
    list: 'payEvents',
    field: 'payEvent',
    selection: PAY_EVENT_FIELDS,
  },
  {
    list: 'cashOutTokensEvents',
    field: 'cashOutTokensEvent',
    selection: 'cashOutCount reclaimAmount reclaimAmountUsd beneficiary token decimals tokenSymbol',
  },
  {
    list: 'mintTokensEvents',
    field: 'mintTokensEvent',
    selection: 'beneficiary beneficiaryTokenCount caller',
  },
  {
    list: 'autoIssueEvents',
    field: 'autoIssueEvent',
    selection: 'beneficiary count stageId',
  },
  {
    list: 'borrowLoanEvents',
    field: 'borrowLoanEvent',
    selection: 'borrowAmount collateral beneficiary token',
  },
  {
    list: 'mintNftEvents',
    field: 'mintNftEvent',
    selection: 'hook tierId tokenId beneficiary totalAmountPaid',
  },
  {
    list: 'bridgeClaimEvents',
    field: 'bridgeClaimEvent',
    selection:
      'peerChainId token beneficiary projectTokenCount terminalTokenAmount caller',
  },
  {
    list: 'sendPayoutToSplitEvents',
    field: 'sendPayoutToSplitEvent',
    selection: PAYOUT_SPLIT_FIELDS,
  },
  {
    list: 'sendReservedTokensToSplitEvents',
    field: 'sendReservedTokensToSplitEvent',
    selection: 'tokenCount beneficiary splitProjectId',
  },
] as const

const BENEFICIARY_ACTIVITY_FIELDS = BENEFICIARY_EVENT_SOURCES.map(
  source => `
    ${source.list}(
      where: { AND: [{ beneficiary: $address }, { from_not: $address }, { version: 6 }] }
      orderBy: "timestamp"
      orderDirection: "desc"
      limit: $limit
      offset: $offset
    ) {
      totalCount
      items {
        id chainId projectId timestamp txHash from version
        project { name logoUri tokenSymbol decimals }
        ${source.selection}
      }
    }`,
).join('\n')

const ACCOUNT_ACTIVITY_QUERY = `query AccountActivity(
  $address: String!
  $limit: Int!
  $offset: Int!
) {
  activityEvents(
    where: { from: $address, version: 6 }
    orderBy: "timestamp"
    orderDirection: "desc"
    limit: $limit
    offset: $offset
  ) {
    totalCount
    items {
      version
      project { name logoUri tokenSymbol decimals }
      ${ACTIVITY_EVENT_FIELDS}
    }
  }
  ${BENEFICIARY_ACTIVITY_FIELDS}
}`

type BsBeneficiaryEventRow = {
  id: string
  chainId: number
  projectId: number
  timestamp: number
  txHash: string
  from: string
  version: number
  project: BsAccountActivityEvent['project']
} & Record<string, unknown>

/**
 * Everything an account did across V6 projects and chains, newest first.
 * One page per call — the account view's load-more grows the offset instead
 * of paginating to exhaustion.
 *
 * Two branches merge into a page: activityEvents the account sent, plus
 * beneficiary-side rows from the per-type event tables (which exclude
 * self-sent rows at the source, so the branches are disjoint). Every branch
 * is read from the head down to offset + limit and the merged, deduped
 * window is sliced — offset pagination spans the union exactly.
 */
export async function getAccountActivity(
  address: string,
  { limit = 25, offset = 0, signal }: { limit?: number; offset?: number; signal?: AbortSignal } = {},
): Promise<{ items: BsAccountActivityEvent[]; totalCount: number }> {
  const addressLower = address.toLowerCase()
  const targetCount = offset + limit
  const listNames = [
    'activityEvents',
    ...BENEFICIARY_EVENT_SOURCES.map(source => source.list),
  ]
  const pages = Object.fromEntries(
    listNames.map(name => [name, { items: [] as unknown[], totalCount: 0 }]),
  ) as Record<string, { items: unknown[]; totalCount: number }>

  let pageOffset = 0
  while (pageOffset < targetCount) {
    const pageLimit = Math.min(500, targetCount - pageOffset)
    const data = await bendystraw<
      Record<string, { items: unknown[]; totalCount: number }>
    >(
      ACCOUNT_ACTIVITY_QUERY,
      { address: addressLower, limit: pageLimit, offset: pageOffset },
      { policy: 'standard', signal },
    )
    for (const name of listNames) {
      const root = data[name]
      pages[name].items.push(...(root?.items ?? []))
      pages[name].totalCount = root?.totalCount ?? pages[name].items.length
    }
    pageOffset += pageLimit
    if (
      listNames.every(
        name => pages[name].items.length >= pages[name].totalCount,
      )
    ) {
      break
    }
  }

  let totalCount = pages.activityEvents.totalCount
  const merged = [
    ...(pages.activityEvents.items as BsAccountActivityEvent[]),
  ]
  for (let index = 0; index < BENEFICIARY_EVENT_SOURCES.length; index += 1) {
    const source = BENEFICIARY_EVENT_SOURCES[index]
    const page = pages[source.list]
    totalCount += page.totalCount
    for (const row of page.items as BsBeneficiaryEventRow[]) {
      const {
        id,
        chainId,
        projectId,
        timestamp,
        txHash,
        from,
        version,
        project,
        ...eventFields
      } = row
      merged.push({
        id,
        chainId,
        projectId,
        timestamp,
        txHash,
        from,
        version,
        project,
        [source.field]: { ...eventFields, from },
      } as unknown as BsAccountActivityEvent)
    }
  }

  merged.sort(
    (a, b) => b.timestamp - a.timestamp || (a.id < b.id ? -1 : 1),
  )
  const seen = new Set<string>()
  const deduped = merged.filter(event => {
    if (seen.has(event.id)) return false
    seen.add(event.id)
    return true
  })
  // `totalCount` is the sum of per-branch counts, but the branches are deduped by id. Any row
  // counted twice would otherwise make "Load more (X of Y)" overstate Y and leave a page that
  // never arrives — subtract what the dedupe actually removed.
  const duplicatesInWindow = merged.length - deduped.length
  return {
    items: deduped.slice(offset, offset + limit),
    totalCount: totalCount - duplicatesInWindow,
  }
}

/**
 * Every V6 project owned by any of the given addresses (an account plus the
 * Safes it signs for).
 */
export async function getProjectsOwnedBy(
  owners: string[],
  { signal }: { signal?: AbortSignal } = {},
): Promise<BsProject[]> {
  if (!owners.length) return []
  const page = await getPagedItems<BsProject>(
    `query($owners: [String!]!, $limit: Int!, $offset: Int!) {
      projects(
        where: { owner_in: $owners, version: 6 }
        orderBy: "volumeUsd"
        orderDirection: "desc"
        limit: $limit
        offset: $offset
      ) { items { ${PROJECT_FIELDS} } totalCount }
    }`,
    'projects',
    { owners: owners.map(owner => owner.toLowerCase()) },
    { pageSize: 200, max: Number.POSITIVE_INFINITY, signal },
  )
  return page.items
}

export type BsOperatorGrant = {
  chainId: number
  projectId: number
  /** JBPermissionIds the operator holds. */
  permissions: number[]
  /** The account that granted the permissions. */
  account: string
  operator: string
  isRevnetOperator: boolean | null
  /** Protocol version of the granting project. */
  version: number
}

/** Every live permission grant held BY an operator, across all V6 projects. */
export async function getOperatorGrants(
  operator: string,
): Promise<BsOperatorGrant[]> {
  const page = await getPagedItems<BsOperatorGrant>(
    `query($operator: String!, $limit: Int!, $offset: Int!) {
      permissionHolders(
        where: { operator: $operator, version: 6 }
        limit: $limit
        offset: $offset
      ) {
        items {
          chainId projectId permissions account operator isRevnetOperator
          version
        }
        totalCount
      }
    }`,
    'permissionHolders',
    { operator: operator.toLowerCase() },
    { pageSize: 200, max: Number.POSITIVE_INFINITY },
  )
  return page.items.filter(row => (row.permissions?.length ?? 0) > 0)
}

/**
 * Display metadata for exact (chainId, projectId, version) deployments —
 * the operated-projects section resolves grant rows to names this way.
 * Refs are number-validated before being inlined into the filter.
 */
export async function getProjectsByRefs(
  refs: VersionedProjectRef[],
  { signal }: { signal?: AbortSignal } = {},
): Promise<BsProject[]> {
  const wheres = projectRefsWheres(refs)
  if (!wheres.length) return []
  const pages = await Promise.all(
    wheres.map(where =>
      bendystraw<{ projects: { items: BsProject[] } }>(
        PROJECTS_BY_FILTER_QUERY,
        { where, limit: 200 },
        { policy: 'stable', signal },
      ),
    ),
  )
  return pages.flatMap(data =>
    data.projects.items.filter(project =>
      matchesProjectRef(
        {
          chainId: project.chainId,
          projectId: project.projectId,
          version: project.version,
        },
        refs,
      ),
    ),
  )
}

export type BsAccountTokenHolding = {
  chainId: number
  projectId: number
  /** 18-decimal fixed-point token balance (credits + claimed ERC-20). */
  balance: string
  /** The unclaimed-credit share of `balance`. */
  creditBalance: string
  /** The claimed ERC-20 share of `balance`. */
  erc20Balance: string
}

/**
 * Positive V6 project-token balances held by an account, across chains,
 * largest first, paginated to completion.
 */
export async function getAccountTokenHoldings(
  account: string,
): Promise<{ items: BsAccountTokenHolding[]; totalCount: number }> {
  return getPagedItems<BsAccountTokenHolding>(
    `query($address: String!, $limit: Int!, $offset: Int!) {
      participants(
        where: { address: $address, balance_gt: "0", version: 6 }
        orderBy: "balance"
        orderDirection: "desc"
        limit: $limit
        offset: $offset
      ) {
        items { chainId projectId balance creditBalance erc20Balance }
        totalCount
      }
    }`,
    'participants',
    { address: account.toLowerCase() },
    { pageSize: 200, max: Number.POSITIVE_INFINITY },
  )
}

export type BsAccountNft = {
  chainId: number
  projectId: number
  tokenId: string
  tierId: number
  createdAt: number
  hook: { address: string } | null
  /** Indexed tier display metadata; either field may be missing. */
  tier: {
    resolvedUri: string | null
    metadata: Record<string, unknown> | null
  } | null
}

/**
 * Every indexed V6 721 shop item an account currently owns, across chains,
 * newest first, paginated to completion.
 */
export async function getAccountNfts(
  account: string,
): Promise<{ items: BsAccountNft[]; totalCount: number }> {
  const page = await getPagedItems<BsAccountNft>(
    `query($owner: String!, $limit: Int!, $offset: Int!) {
      nfts(
        where: { owner: $owner, version: 6 }
        orderBy: "createdAt"
        orderDirection: "desc"
        limit: $limit
        offset: $offset
      ) {
        items {
          chainId projectId tokenId tierId createdAt
          hook { address }
          tier { resolvedUri metadata }
        }
        totalCount
      }
    }`,
    'nfts',
    { owner: account.toLowerCase() },
    { pageSize: 200, max: Number.POSITIVE_INFINITY },
  )
  return {
    items: page.items.map(row => ({
      ...row,
      tokenId: String(row.tokenId),
      tierId: Number(row.tierId),
      createdAt: Number(row.createdAt),
    })),
    totalCount: page.totalCount,
  }
}

export async function getPermissionHoldersAcrossDeployments(
  deployments: { chainId: number; projectId: number; authority?: string | null }[],
  { signal }: { signal?: AbortSignal } = {},
): Promise<BsPermissionHolder[]> {
  const unique = new Map(
    deployments.map(deployment => [
      `${deployment.chainId}:${deployment.projectId}`,
      deployment,
    ]),
  )
  const rows = await Promise.all(
    [...unique.values()].flatMap(deployment => [
      getPermissionHolders(deployment.chainId, deployment.projectId, signal),
      // Wildcard grants from this project's own authority. Without a resolved
      // authority there is no grantor to scope to, so skip rather than pull
      // every account's wildcards on the chain.
      deployment.authority
        ? getWildcardPermissionHolders(deployment.chainId, deployment.authority, signal)
        : Promise.resolve([]),
    ]),
  )
  return rows.flat()
}

/**
 * Grants an account made on JBPermissions.WILDCARD_PROJECT_ID (0). They apply
 * to every project that account owns, so an operator holding ROOT this way
 * controls the project while appearing in no project-scoped query.
 */
async function getWildcardPermissionHolders(
  chainId: number,
  account: string,
  signal?: AbortSignal,
): Promise<BsPermissionHolder[]> {
  const page = await getPagedItems<BsPermissionHolder>(
    `query($chainId: Int!, $account: String!, $limit: Int!, $offset: Int!) {
        permissionHolders(
          where: { chainId: $chainId, projectId: 0, account: $account, version: 6 }
          limit: $limit
          offset: $offset
        ) {
          items { chainId account operator permissions isRevnetOperator }
          totalCount
        }
      }`,
    'permissionHolders',
    { chainId, account },
    { pageSize: 200, max: Number.POSITIVE_INFINITY, signal },
  ).catch((error: unknown) => {
    // A caller that left gets its abort, never an empty answer.
    if (signal?.aborted) throw error
    return { items: [] as BsPermissionHolder[], totalCount: 0 }
  })
  return page.items
    .filter(row => (row.permissions?.length ?? 0) > 0)
    .map(row => ({ ...row, wildcard: true }))
}
