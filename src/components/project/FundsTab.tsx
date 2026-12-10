'use client'

import { legacyAllowanceKeys, legacyUseAllowanceKey } from '@/lib/legacy-intents'
import { allowanceIntent } from '@bananapus/nana-sdk-core/review'

import { projectDisplayKey, invalidateProjectDisplayQueries } from '@/lib/project-display-cache'

import {
  accountingContextsQuery,
  accountingContextSymbolsQuery,
  currentRulesetQuery,
  projectDisplayQuery,
  type ProjectDisplayReader,
} from '@/lib/project-display-queries'
import {
  JBCoreContracts,
  NATIVE_TOKEN,
  SPLITS_TOTAL_PERCENT,
  jbV6ContractAddress,
  jbFundAccessLimitsAbi,
  jbProjectsAbi,
  jbSplitsAbi,
  jbTerminalStoreAbi,
  type JBChainId,
} from '@bananapus/nana-sdk-core'
import {
  BASE_CURRENCY_ETH,
  BASE_CURRENCY_USD,
  getCurrentRuleset,
  hasPermissions,
  JBPermissionIdsV6,
  payoutSplitGroupId,
  type JBAccountingContext,
} from '@bananapus/nana-sdk-core/v6'
import { byChainOrder, explorerTxUrl } from '@/lib/chainDisplay'
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import {
  formatUnits,
  type Address,
  type PublicClient,
} from 'viem'
import { useConfig, usePublicClient } from 'wagmi'
import { FundsTabSkeleton } from '@/components/LoadingSkeletons'
import { readTreasuryUsdPrice, treasuryTotal } from '@/components/project/ProjectStats'
import { DistributionBatchFlow } from '@/components/project/DistributionBatchFlow'
import { getPublicClient } from 'wagmi/actions'
import { ChainIcon } from '@/components/ChainIcon'
import { SplitRecipient, type Split } from '@/components/project/SplitRecipient'
import { TxProgress, type TxConfirmRow } from '@/components/ui/TxProgress'
import { TxError } from '@/components/ui/TxError'
import { reviewedCall, useReviewedAction } from '@/hooks/useReviewedAction'
import { useWallet } from '@/hooks/useWallet'
import { useViewedAccount } from '@/hooks/useViewedAccount'
import { FlowError, shortError } from '@/lib/errors'
import {
  exactUnits,
  excessDecimals,
  fmtPct,
  formatTokenAmount,
  formatUsd18,
  treasuryUsdValue,
} from '@/lib/format'
import { isCanonicalUsdc, tokenSymbol } from '@/lib/token-symbol'
import { chainName } from '@/lib/urn'
import { buildUseAllowanceRequest } from '@/lib/transaction-builders'

/** A payout limit or surplus allowance entry with its live usage. */
type LimitLine = {
  /** The configured limit, in the currency's fixed-point terms. */
  amount: bigint
  /** The currency the limit is denominated in. */
  currency: number
  /** How much of the limit has been used this cycle/ruleset. */
  used: bigint
  /** amount - used, floored at zero. */
  remaining: bigint
}

/** Limit/allowance amounts are ALWAYS fixed-point scaled to the accounting
 *  context's decimals, whatever currency they are denominated in. Ground
 *  truth is JBTerminalStore.recordPayoutFor/recordUsedAllowanceOf: `amount`
 *  is compared directly against the stored limit, and the cross-currency
 *  conversion multiplies by a dimensionless price ratio whose 10^18 scaling
 *  cancels — so the input's fixed-point scale carries straight through to the
 *  accounting-token output. A $100 limit on a 6-dec USDC context is 100e6. */
export function currencyDecimals(
  _currency: number,
  ctx: JBAccountingContext,
): number {
  return ctx.decimals
}

/** An allowance withdrawal can only be reviewed in whole token units. */
export function allowanceInputAmount(amount: string, decimals: number): bigint {
  try {
    const units = exactUnits(amount, decimals)
    return units > 0n ? units : 0n
  } catch {
    return 0n
  }
}

function currencyLabel(
  currency: number,
  ctx: JBAccountingContext,
  tokenSymbol: string,
): string {
  if (currency === ctx.currency) return tokenSymbol
  if (currency === BASE_CURRENCY_ETH) return 'ETH'
  if (currency === BASE_CURRENCY_USD) return 'USD'
  return `currency #${currency}`
}

function formatPercent(percent: number): string {
  return fmtPct((percent / SPLITS_TOTAL_PERCENT) * 100)
}

function bigintMin(a: bigint, b: bigint): bigint {
  return a < b ? a : b
}

type FundsKindDescriptor = {
  key: string
  homeToken: Address
  native: boolean
  symbol: string
  decimals: number
}

type ChainFundsSnapshot = {
  chainId: JBChainId
  projectId: number
  ctx: JBAccountingContext
  tokenSymbol: string
  balance: bigint
  usd: bigint | null
  surplus: bigint
  payoutLines: LimitLine[]
  allowanceLines: LimitLine[]
  splits: readonly Split[]
  rulesetId: number
  rulesetCycleNumber: number
  ownerMustSendPayouts: boolean
  terminal: Address
  store: Address
  limitsAddress: Address
  etherscanHost?: string
}

type ChainFundsResult = {
  chainId: JBChainId
  projectId: number
  verified: boolean
  pending?: boolean
  snapshot: ChainFundsSnapshot | null
}

type FundsKind = FundsKindDescriptor & {
  snapshots: ChainFundsResult[]
  totalBalance: bigint
  readsVerified: boolean
}

async function readChainFunds(
  queryClient: ProjectDisplayReader,
  config: ReturnType<typeof useConfig>,
  pair: readonly [number, number],
  descriptor: FundsKindDescriptor,
  homeChainId: JBChainId,
): Promise<ChainFundsResult> {
  const chainId = pair[0] as JBChainId
  const projectId = pair[1]
  const client = getPublicClient(config, { chainId }) as
    | PublicClient
    | undefined
  const terminal = jbV6ContractAddress[JBCoreContracts.JBMultiTerminal][
    chainId
  ] as Address | undefined
  const store = jbV6ContractAddress[JBCoreContracts.JBTerminalStore][
    chainId
  ] as Address | undefined
  const limitsAddress = jbV6ContractAddress[
    JBCoreContracts.JBFundAccessLimits
  ][chainId] as Address | undefined
  const splitsAddress = jbV6ContractAddress[JBCoreContracts.JBSplits][
    chainId
  ] as Address | undefined
  const pricesAddress = jbV6ContractAddress[JBCoreContracts.JBPrices][
    chainId
  ] as Address | undefined

  if (!client || !terminal || !store || !limitsAddress || !splitsAddress) {
    throw new Error('No public client or protocol deployment')
  }

  const pid = BigInt(projectId)
  const [contexts, current] = await Promise.all([
    queryClient.fetchQuery(accountingContextsQuery(client, { chainId, projectId: pid })),
    queryClient.fetchQuery(currentRulesetQuery(client, { chainId, projectId: pid })),
  ])
  const candidates = await Promise.all(
    contexts.map(async ctx => ({
      ctx,
      symbol: await tokenSymbol(client, ctx.token, { chainId }),
    })),
  )
  const match = candidates.find(({ ctx, symbol }) => {
    const native = ctx.token.toLowerCase() === NATIVE_TOKEN.toLowerCase()
    if (chainId === homeChainId && ctx.token === descriptor.homeToken) return true
    return descriptor.native
      ? native
      : !native &&
          ctx.decimals === descriptor.decimals &&
          symbol.toLowerCase() === descriptor.symbol.toLowerCase()
  })
  if (!match) return { chainId, projectId, verified: true, snapshot: null }

  const { ctx, symbol } = match
  const rulesetId = current.ruleset.id
  const cycleNumber = current.ruleset.cycleNumber
  const [balance, payoutLimits, surplusAllowances, surplus, splits] =
    await Promise.all([
      client.readContract({
        address: store,
        abi: jbTerminalStoreAbi,
        functionName: 'balanceOf',
        args: [terminal, pid, ctx.token],
      }),
      client.readContract({
        address: limitsAddress,
        abi: jbFundAccessLimitsAbi,
        functionName: 'payoutLimitsOf',
        args: [pid, BigInt(rulesetId), terminal, ctx.token],
      }),
      client.readContract({
        address: limitsAddress,
        abi: jbFundAccessLimitsAbi,
        functionName: 'surplusAllowancesOf',
        args: [pid, BigInt(rulesetId), terminal, ctx.token],
      }),
      client
        .readContract({
          address: store,
          abi: jbTerminalStoreAbi,
          functionName: 'currentSurplusOf',
          args: [
            pid,
            [terminal],
            [ctx.token],
            BigInt(ctx.decimals),
            BigInt(ctx.currency),
          ],
        }),
      client
        .readContract({
          address: splitsAddress,
          abi: jbSplitsAbi,
          functionName: 'splitsOf',
          args: [pid, BigInt(rulesetId), payoutSplitGroupId(ctx.token)],
        }),
    ])

  const payoutUsage = await Promise.all(
    payoutLimits.map(limit =>
      client.readContract({
        address: store,
        abi: jbTerminalStoreAbi,
        functionName: 'usedPayoutLimitOf',
        args: [
          terminal,
          pid,
          ctx.token,
          BigInt(cycleNumber),
          BigInt(limit.currency),
        ],
      }),
    ),
  )
  const allowanceUsage = await Promise.all(
    surplusAllowances.map(allowance =>
      client.readContract({
        address: store,
        abi: jbTerminalStoreAbi,
        functionName: 'usedSurplusAllowanceOf',
        args: [
          terminal,
          pid,
          ctx.token,
          BigInt(rulesetId),
          BigInt(allowance.currency),
        ],
      }),
    ),
  )
  const payoutLines = payoutLimits.map((limit, index) => {
    const used = payoutUsage[index] ?? 0n
    return {
      amount: limit.amount,
      currency: limit.currency,
      used,
      remaining: limit.amount > used ? limit.amount - used : 0n,
    }
  })
  const allowanceLines = surplusAllowances.map((allowance, index) => {
    const used = allowanceUsage[index] ?? 0n
    return {
      amount: allowance.amount,
      currency: allowance.currency,
      used,
      remaining: allowance.amount > used ? allowance.amount - used : 0n,
    }
  })
  const usdPrice = pricesAddress
    ? await readTreasuryUsdPrice(client, pricesAddress, pid, ctx.currency)
    : null
  const usd = treasuryUsdValue({
    balance,
    usdPrice,
    canonicalUsdc: isCanonicalUsdc(ctx.token, chainId),
    decimals: ctx.decimals,
  })

  return {
    chainId,
    projectId,
    verified: true,
    snapshot: {
      chainId,
      projectId,
      ctx,
      tokenSymbol: symbol,
      balance,
      usd,
      surplus,
      payoutLines,
      allowanceLines,
      splits,
      rulesetId,
      rulesetCycleNumber: cycleNumber,
      ownerMustSendPayouts: current.metadata.ownerMustSendPayouts,
      terminal,
      store,
      limitsAddress,
    },
  }
}

const UNLIMITED_FLOOR = 2n ** 200n

function remainingLabel(
  lines: LimitLine[],
  ctx: JBAccountingContext,
  tokenSymbol: string,
  balance?: bigint,
): string {
  const configured = lines.filter(line => line.amount > 0n)
  if (!configured.length) return 'None'
  return configured
    .map(line => {
      const label = currencyLabel(line.currency, ctx, tokenSymbol)
      if (line.amount >= UNLIMITED_FLOOR) return `Unlimited ${label}`
      const remaining =
        balance !== undefined && line.currency === ctx.currency
          ? bigintMin(line.remaining, balance)
          : line.remaining
      return `${formatTokenAmount(
        remaining,
        currencyDecimals(line.currency, ctx),
      )} ${label}`
    })
    .join(' + ')
}

/**
 * A single, token-tabbed Funds surface matching website/: the selected
 * accounting token is aggregated across every deployment, then broken down
 * by chain. Payouts select live destinations; surplus allowances stay local.
 */
export function FundsTab({
  chainId,
  projectId,
  chains,
}: {
  chainId: JBChainId
  projectId: number
  chains: readonly [number, number][]
}) {
  const queryClient = useQueryClient()
  const config = useConfig()
  const [selectedKey, setSelectedKey] = useState('')
  const chainPairs = useMemo<readonly [number, number][]>(() => {
    const homePair: [number, number] = [chainId, projectId]
    const supplied: readonly [number, number][] = chains.length
      ? chains
      : [homePair]
    return supplied.some(([id, pid]) => id === chainId && pid === projectId)
      ? supplied
      : [homePair, ...supplied]
  }, [chains, chainId, projectId])

  const homeClient = getPublicClient(config, { chainId }) as PublicClient | undefined
  const descriptorsQuery = useQuery({
    ...accountingContextSymbolsQuery(homeClient!, queryClient, { chainId, projectId: BigInt(projectId) }),
    enabled: !!homeClient,
  })
  const descriptors = useMemo(() => (descriptorsQuery.data ?? []).map(ctx => {
    const native = ctx.token.toLowerCase() === NATIVE_TOKEN.toLowerCase()
    return {
      key: native ? 'native' : `${ctx.symbol.toLowerCase()}:${ctx.decimals}`,
      homeToken: ctx.token,
      native,
      symbol: ctx.symbol,
      decimals: ctx.decimals,
    }
  }), [descriptorsQuery.data])
  const snapshotQueries = useQueries({ queries: descriptors.flatMap(descriptor => chainPairs.map(pair => {
    const rowChainId = pair[0] as JBChainId
    const project = { chainId: rowChainId, projectId: BigInt(pair[1]) }
    return projectDisplayQuery(queryClient, {
      queryKey: [...projectDisplayKey(project, 'fundsSnapshot'), chainId, descriptor],
      retry: 1,
      queryFn: reader => readChainFunds(reader, config, pair, descriptor, chainId),
    })
  })) })
  const matrix: FundsKind[] = descriptors.map((descriptor, descriptorIndex) => {
    const snapshots = chainPairs.map(([id, pid], chainIndex) => {
      const query = snapshotQueries[descriptorIndex * chainPairs.length + chainIndex]
      return query.data ?? { chainId: id as JBChainId, projectId: pid, verified: false, snapshot: null, pending: query.isPending }
    })
    const present = snapshots.flatMap(result => result.snapshot ? [result.snapshot] : [])
    const readsVerified = snapshots.every(result => result.verified)
    return {
      ...descriptor,
      snapshots,
      totalBalance: present.reduce((sum, snapshot) => sum + snapshot.balance, 0n),
      readsVerified,
    }
  })
  const refetch = () => Promise.all(chainPairs.map(([id]) => invalidateProjectDisplayQueries(queryClient, id)))
  const isLoading = descriptorsQuery.isLoading

  useEffect(() => {
    if (!matrix?.length) return
    if (!matrix.some(kind => kind.key === selectedKey)) {
      setSelectedKey(matrix[0].key)
    }
  }, [matrix, selectedKey])

  if (isLoading) {
    return <FundsTabSkeleton />
  }
  if (descriptorsQuery.isError && !matrix.length) {
    return <div className="card p-6"><p>Funds could not be loaded. <button className="underline" onClick={() => void descriptorsQuery.refetch()}>Retry</button></p></div>
  }
  if (!matrix.length) {
    return (
      <div className="card p-6">
        <span className="field-label">Funds</span>
        <p className="mt-2 text-sm text-smoke-700">
          This project doesn&apos;t have an accounting token yet.
        </p>
      </div>
    )
  }

  const selected =
    matrix.find(kind => kind.key === selectedKey) ?? matrix[0]
  const home = selected.snapshots.find(
    result => result.chainId === chainId && result.projectId === projectId,
  )?.snapshot
  // The same total as the page header: priced tokens, the unpriced named.
  const allReadsVerified = matrix.every(kind => kind.readsVerified)
  const treasury = allReadsVerified
    ? treasuryTotal(
        matrix.flatMap(kind =>
          kind.snapshots.flatMap(result =>
            result.snapshot ? [{ ...result.snapshot, symbol: kind.symbol }] : [],
          ),
        ),
        [],
      )
    : null
  const hasPayoutLimit =
    home?.payoutLines.some(line => line.amount > 0n) ?? false
  const activePayoutLine =
    home?.payoutLines.find(line => line.remaining > 0n) ??
    home?.payoutLines[0]

  return (
    <div className="card p-6">
      <span className="field-label">Funds</span>
      <p className="mt-2 text-sm text-smoke-700">Total balance</p>
      <p className="mt-1 font-agrandir text-2xl font-medium text-ink">
        {treasury ? formatUsd18(treasury.usd) : '—'}
      </p>
      {treasury?.unpriced.length ? (
        <p className="mt-1 text-xs text-smoke-500">
          Excludes {treasury.unpriced.join(', ')}: no USD price
        </p>
      ) : null}

      <div className="mt-5 flex flex-wrap gap-x-6 border-b border-smoke-200">
        {matrix.map(kind => {
          const active = kind.key === selected.key
          return (
            <button
              key={kind.key}
              type="button"
              onClick={() => setSelectedKey(kind.key)}
              className={`inline-flex items-baseline gap-2 border-b-2 px-1 pb-2 text-sm font-medium transition-colors ${
                active
                  ? 'border-bluebs-500'
                  : 'border-transparent hover:text-ink'
              }`}
            >
              <span
                className={active ? 'text-bluebs-700' : 'text-smoke-700'}
              >
                {kind.symbol}
              </span>
              <span className="text-xs font-normal text-smoke-600">
                {kind.readsVerified ? formatTokenAmount(kind.totalBalance, kind.decimals) : '…'}
              </span>
            </button>
          )
        })}
      </div>

      <p className="mt-5 text-sm text-smoke-700">{selected.readsVerified ? 'Balance' : 'Verified balance so far'}</p>
      <p className="mt-1 font-agrandir text-2xl font-medium text-ink">
        {formatTokenAmount(selected.totalBalance, selected.decimals)}{' '}
        {selected.symbol}
      </p>

      <div className="mt-5 overflow-x-auto">
        <table className="w-full whitespace-nowrap text-sm">
          <thead>
            <tr className="border-b border-smoke-200 text-left text-xs text-smoke-500">
              <th className="pb-2 font-normal">Chain</th>
              <th className="pb-2 text-right font-normal">Balance</th>
              <th className="pb-2 text-right font-normal">
                Payout limit remaining
              </th>
              <th className="pb-2 text-right font-normal">Surplus</th>
            </tr>
          </thead>
          <tbody>
            {selected.snapshots.map(result => {
              const snapshot = result.snapshot
              return (
                <tr
                  key={`${result.chainId}:${result.projectId}`}
                  className="border-b border-smoke-100 last:border-0"
                >
                  <td className="w-px py-2 pr-4">
                    <ChainIcon
                      chainId={result.chainId}
                      size={18}
                      standalone
                    />
                  </td>
                  <td className="py-2 text-right">
                    {snapshot
                      ? `${formatTokenAmount(
                          snapshot.balance,
                          snapshot.ctx.decimals,
                        )} ${snapshot.tokenSymbol}`
                      : result.verified
                        ? 'Not added'
                        : result.pending ? 'Loading…' : 'Unavailable'}
                  </td>
                  <td className="py-2 text-right">
                    {snapshot
                      ? remainingLabel(
                          snapshot.payoutLines,
                          snapshot.ctx,
                          snapshot.tokenSymbol,
                          snapshot.balance,
                        )
                      : '—'}
                  </td>
                  <td className="py-2 text-right">
                    {snapshot
                      ? `${formatTokenAmount(
                          snapshot.surplus,
                          snapshot.ctx.decimals,
                        )} ${snapshot.tokenSymbol}`
                      : '—'}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {!allReadsVerified ? <p className="mt-3 text-sm text-smoke-700">{matrix.some(kind => kind.snapshots.some(result => result.pending)) ? 'Other chains are still loading.' : 'Some chains could not be verified.'} <button className="underline" onClick={() => void refetch()}>Retry</button></p> : null}

      {home ? (
        <div className="mt-6 grid gap-6 border-t border-smoke-200 pt-6 lg:grid-cols-2">
          <section className="min-w-0 lg:border-r lg:border-smoke-200 lg:pr-6">
            <p className="flex items-center gap-1.5 text-sm text-smoke-700">
              <ChainIcon chainId={chainId} size={16} />
              Current payout limit remaining
            </p>
            <p className="mt-1 text-lg font-medium text-ink">
              {remainingLabel(
                home.payoutLines,
                home.ctx,
                home.tokenSymbol,
                home.balance,
              )}
            </p>
            <p className="mt-5 text-sm text-smoke-700">Payouts</p>
            {hasPayoutLimit ? (
              <PayoutsTable
                chainId={chainId}
                splits={home.splits}
                activeLine={activePayoutLine}
                ctx={home.ctx}
                tokenSymbol={home.tokenSymbol}
                balance={home.balance}
              />
            ) : (
              <p className="mt-1 text-sm text-ink">
                No payout limit is configured for this token in the current
                ruleset.
              </p>
            )}
            <div className="mt-4">
              <DistributionBatchFlow kind="payouts" chainId={chainId} projectId={projectId} chains={chainPairs} homeToken={home.ctx.token} onDone={() => void refetch()} />
            </div>
          </section>

          <SurplusAllowance
            key={selected.key}
            chainId={chainId}
            results={selected.snapshots}
            onDone={() => void refetch()}
          />
        </div>
      ) : null}
    </div>
  )
}

function PayoutsTable({
  chainId,
  splits,
  activeLine,
  ctx,
  tokenSymbol,
  balance,
}: {
  chainId: JBChainId
  splits: readonly Split[]
  activeLine: LimitLine | undefined
  ctx: JBAccountingContext
  tokenSymbol: string
  balance: bigint
}) {
  // Each recipient's share of what can still be paid out this cycle.
  const distributable = activeLine
    ? activeLine.currency === ctx.currency
      ? bigintMin(activeLine.remaining, balance)
      : activeLine.remaining
    : 0n
  const amountDecimals = activeLine
    ? currencyDecimals(activeLine.currency, ctx)
    : ctx.decimals
  const amountLabel = activeLine
    ? currencyLabel(activeLine.currency, ctx, tokenSymbol)
    : tokenSymbol

  const totalPercent = splits.reduce((sum, split) => sum + split.percent, 0)
  const ownerPercent = Math.max(0, SPLITS_TOTAL_PERCENT - totalPercent)

  const shareOf = (percent: number) =>
    (distributable * BigInt(percent)) / BigInt(SPLITS_TOTAL_PERCENT)

  return (
    <div className="mt-4">
      <div className="mt-2 overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-smoke-500">
              <th className="pb-1.5 font-normal">Recipient</th>
              <th className="pb-1.5 text-right font-normal">Share</th>
              <th className="pb-1.5 text-right font-normal">Would receive</th>
            </tr>
          </thead>
          <tbody className="text-ink">
            {splits.map((split, i) => (
              <tr key={i} className="border-t border-smoke-100">
                <td className="py-1.5 pr-3">
                  <SplitRecipient
                    split={split}
                    chainId={chainId}
                  />
                </td>
                <td className="py-1.5 text-right">
                  {formatPercent(split.percent)}
                </td>
                <td className="py-1.5 text-right">
                  {formatTokenAmount(shareOf(split.percent), amountDecimals)}{' '}
                  {amountLabel}
                </td>
              </tr>
            ))}
            {ownerPercent > 0 ? (
              <tr className="border-t border-smoke-100">
                <td className="py-1.5 pr-3 text-smoke-700">
                  Project owner (the rest)
                </td>
                <td className="py-1.5 text-right">
                  {formatPercent(ownerPercent)}
                </td>
                <td className="py-1.5 text-right">
                  {formatTokenAmount(shareOf(ownerPercent), amountDecimals)}{' '}
                  {amountLabel}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  )
}

/** A reviewed, ready-to-send transaction: the exact args (including the min
 *  that was displayed) are frozen here so what the user confirms is what's
 *  sent. */
type ReviewedTx = {
  request: ReturnType<typeof buildUseAllowanceRequest>
  /** The simulated amount that will be paid out, in the token's decimals. */
  quote: bigint
  /** The minTokensPaidOut param inside `args`, in the token's decimals. */
  min: bigint
  /** The account the review was made for. */
  account: Address
  /** Its minimum re-quotes on retry: the write hold key of what the user chose. */
  intent: string
  /** The keys the last release built for this payout (legacy-intents). */
  legacy: string[]
}

/** Whether the account may spend a project's surplus allowance on a chain:
 *  its owner, or an operator the owner gave USE_ALLOWANCE. */
export async function canUseAllowance(client: PublicClient, chainId: JBChainId, projectId: number, account: Address): Promise<boolean> {
  const owner = await client.readContract({
    abi: jbProjectsAbi,
    address: jbV6ContractAddress[JBCoreContracts.JBProjects][chainId],
    functionName: 'ownerOf',
    args: [BigInt(projectId)],
  })
  if (owner.toLowerCase() === account.toLowerCase()) return true
  return hasPermissions(client, { chainId, operator: account, account: owner, projectId: BigInt(projectId), permissionIds: [JBPermissionIdsV6.USE_ALLOWANCE] })
}

/** The selected token's surplus allowance on one of the project's chains,
 *  the page's chain first; each chain has its own allowance and its own rights. */
function SurplusAllowance({ chainId, results, onDone }: {
  chainId: JBChainId
  results: ChainFundsResult[]
  onDone: () => void
}) {
  const { address } = useViewedAccount()
  const options = results.filter(result => result.snapshot).sort((a, b) => byChainOrder(a.chainId, b.chainId))
  const [picked, setPicked] = useState<number>(chainId)
  const result = options.find(option => option.chainId === picked) ?? options.find(option => option.chainId === chainId) ?? options[0]
  const home = result?.snapshot
  const client = usePublicClient({ chainId: result?.chainId }) as PublicClient | undefined
  const { data: allowed = false } = useQuery({
    queryKey: ['canUseAllowance', result?.chainId, result?.projectId, address],
    enabled: !!client && !!result && !!address,
    staleTime: 60_000,
    queryFn: () => canUseAllowance(client!, result!.chainId, result!.projectId, address!),
  })
  if (!result || !home) return null
  const hasAllowance = home.allowanceLines.some(line => line.amount > 0n)
  return (
    <section className="min-w-0">
      <p className="flex flex-wrap items-center gap-1.5 text-sm text-smoke-700">
        <ChainIcon chainId={result.chainId} size={16} />
        Current surplus allowance remaining
        {options.length > 1 ? (
          <select
            aria-label="Surplus allowance chain"
            value={result.chainId}
            onChange={event => setPicked(Number(event.target.value))}
            className="input-well select-caret ml-auto min-h-[32px] !w-auto px-2.5 pr-8 text-xs"
          >
            {options.map(option => (
              <option key={option.chainId} value={option.chainId}>
                {chainName(option.chainId)}
              </option>
            ))}
          </select>
        ) : null}
      </p>
      <p className="mt-1 text-lg font-medium text-ink">
        {remainingLabel(home.allowanceLines, home.ctx, home.tokenSymbol)}
      </p>
      <div className="mt-5">
        {allowed && hasAllowance ? (
          <FundsTxFlow
            key={result.chainId}
            chainId={result.chainId}
            projectId={result.projectId}
            ctx={home.ctx}
            terminal={home.terminal}
            store={home.store}
            limitsAddress={home.limitsAddress}
            lines={home.allowanceLines.filter(line => line.amount > 0n)}
            balance={home.balance}
            tokenSymbol={home.tokenSymbol}
            onDone={onDone}
          />
        ) : (
          <button type="button" className="btn-secondary min-h-[40px] px-4 text-sm" disabled>
            Use surplus allowance
          </button>
        )}
      </div>
    </section>
  )
}

function FundsTxFlow({
  chainId,
  projectId,
  ctx,
  terminal,
  store,
  limitsAddress,
  lines,
  balance,
  tokenSymbol,
  onDone,
}: {
  chainId: JBChainId
  projectId: number
  ctx: JBAccountingContext
  terminal: Address
  store: Address
  limitsAddress: Address
  /** The configured surplus allowance entries (amount > 0). */
  lines: LimitLine[]
  /** The project's balance of the token, for the MAX convenience cap. */
  balance: bigint
  tokenSymbol: string
  onDone: () => void
}) {
  const publicClient = usePublicClient({ chainId }) as PublicClient | undefined
  const { isConnected, address, openSignIn } = useWallet()
  const tx = useReviewedAction(chainId)

  const [open, setOpen] = useState(false)
  const [amount, setAmount] = useState('')
  const [currency, setCurrency] = useState<number>(
    lines[0]?.currency ?? ctx.currency,
  )
  const [quoting, setQuoting] = useState(false)
  const [flowError, setFlowError] = useState<string | null>(null)
  const [review, setReview] = useState<ReviewedTx | null>(null)

  const line = lines.find(l => l.currency === currency) ?? lines[0]
  const decimals = line ? currencyDecimals(line.currency, ctx) : ctx.decimals
  const amountLabel = line
    ? currencyLabel(line.currency, ctx, tokenSymbol)
    : tokenSymbol
  const tokenKeyed = line?.currency === ctx.currency

  // Built through the shared helper, which returns null for an unknown chain — the previous
  // template interpolated `undefined` into the host and produced `https://undefined/tx/…`.
  const txUrl = tx.hash ? explorerTxUrl(chainId, tx.hash) : null

  const sending = tx.busy || tx.phase === 'review'
  const busy = quoting || sending

  // Refresh the card's numbers once the transaction lands.
  useEffect(() => {
    if (tx.phase === 'done') onDone()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tx.phase])

  const parsedAmount = allowanceInputAmount(amount, decimals)

  const label = 'Use surplus allowance'

  const closeAndReset = () => {
    setOpen(false)
    setAmount('')
    setFlowError(null)
    setReview(null)
    tx.dismiss()
  }

  /** Re-read live state, validate, and get the quote by simulating the call
   *  with min = 0 — the return value IS the amount that will be paid out. */
  const handleReview = async () => {
    if (!isConnected || !address) {
      openSignIn()
      return
    }
    if (!publicClient || !line || parsedAmount <= 0n || busy) return
    setFlowError(null)
    setQuoting(true)
    try {
      // LIVE re-reads: the ruleset (it may have rolled over), the configured
      // limit, its usage, and the balance — never trust the rendered numbers.
      const fresh = await getCurrentRuleset(publicClient, {
        chainId,
        projectId: BigInt(projectId),
      })
      const [freshLimits, freshBalance] = await Promise.all([
        publicClient.readContract({
          abi: jbFundAccessLimitsAbi,
          address: limitsAddress,
          functionName: 'surplusAllowancesOf',
          args: [
            BigInt(projectId),
            BigInt(fresh.ruleset.id),
            terminal,
            ctx.token,
          ],
        }) as Promise<readonly { amount: bigint; currency: number }[]>,
        publicClient.readContract({
          abi: jbTerminalStoreAbi,
          address: store,
          functionName: 'balanceOf',
          args: [terminal, BigInt(projectId), ctx.token],
        }) as Promise<bigint>,
      ])
      const freshLine = freshLimits.find(l => l.currency === line.currency)
      if (!freshLine || freshLine.amount <= 0n) {
        throw new FlowError(
          'The current rules no longer grant a surplus allowance.',
        )
      }
      const used = (await publicClient.readContract({
        abi: jbTerminalStoreAbi,
        address: store,
        functionName: 'usedSurplusAllowanceOf',
        args: [
          terminal,
          BigInt(projectId),
          ctx.token,
          BigInt(fresh.ruleset.id),
          BigInt(line.currency),
        ],
      })) as bigint
      const remaining = freshLine.amount > used ? freshLine.amount - used : 0n
      if (remaining <= 0n) {
        throw new FlowError(
          'The surplus allowance has already been fully used.',
        )
      }
      if (parsedAmount > remaining) {
        throw new FlowError(
          `That's more than the ${formatTokenAmount(remaining, decimals)} ${amountLabel} still available.`,
        )
      }
      // When the amount is in the token's own terms it can't exceed what the
      // treasury holds. (Other currencies are converted by a price feed —
      // the simulation below is the gate for those.)
      if (tokenKeyed && parsedAmount > freshBalance) {
        throw new FlowError(
          `That's more than the ${formatTokenAmount(freshBalance, ctx.decimals)} ${tokenSymbol} the project holds.`,
        )
      }

      // The exact call args for a given min-out: the quote simulates with 0,
      // and the reviewed transaction reuses the same builder with the
      // enforced min, so the two can never drift.
      const requestWithMin = (min: bigint) => buildUseAllowanceRequest({
        chainId,
        terminal,
        projectId: BigInt(projectId),
        token: ctx.token,
        amount: parsedAmount,
        currency: BigInt(line.currency),
        minTokensPaidOut: min,
        beneficiary: address,
      })

      // Quote: simulate the exact call with min = 0. The simulated return
      // value (netAmountPaidOut) is the quote, in the
      // token's decimals.
      const quoteRequest = requestWithMin(0n)
      const sim = await publicClient.simulateContract({ ...quoteRequest, account: address })
      const quote = sim.result as bigint
      if (quote <= 0n) {
        throw new FlowError(
          'Nothing would be paid out for that amount — try a different one.',
        )
      }

      // Allowance withdrawals retain a 1% minimum-output tolerance.
      const min = (quote * 99n) / 100n

      setReview({
        request: requestWithMin(min),
        quote,
        min,
        account: address,
        // The project's payout of this token and currency to this beneficiary, no amount.
        intent: allowanceIntent({ chainId, project: projectId, terminal, token: ctx.token, currency: line.currency, beneficiary: address }),
        legacy: [
          legacyUseAllowanceKey({ chainId, projectId, token: ctx.token, currency: line.currency, beneficiary: address }),
          ...legacyAllowanceKeys({ chainId, projectId, terminal, token: ctx.token, amount, currency: line.currency, beneficiary: address }),
        ],
      })
    } catch (e) {
      setFlowError(e instanceof FlowError ? e.message : shortError(e))
    } finally {
      setQuoting(false)
    }
  }

  const handleConfirm = () => {
    if (!review || sending) return
    // The reviewed args embed the beneficiary: only that account may send them.
    void tx.run({ account: review.account, calls: [reviewedCall(review.request, { intent: review.intent, legacy: review.legacy })] })
  }

  const closeReview = () => {
    setReview(null)
    if (tx.phase !== 'done') tx.dismiss()
  }

  if (!line) return null

  const dialog = review || quoting ? (
    <TxProgress
      receiptPending={tx.receiptPending}
      open
      preparing={!review}
      onClose={closeReview}
      title={tx.phase === 'done' ? 'Funds withdrawn' : 'Confirm withdrawal'}
      rows={(() => {
        if (!review) return []
        const rows: TxConfirmRow[] = [
          {
            label: 'Withdraw',
            value: `${formatUnits(review.request.args[2], decimals)} ${amountLabel}`,
            strong: true,
          },
        ]
        if (!tokenKeyed) rows.push({ label: 'Paid in', value: tokenSymbol })
        rows.push(
          {
            label: 'You get',
            value: `~${formatUnits(review.quote, ctx.decimals)} ${tokenSymbol}`,
          },
          {
            label: 'At least',
            value: `${formatUnits(review.min, ctx.decimals)} ${tokenSymbol}`,
          },
          { label: 'Recipient', value: review.account, mono: true },
          { label: 'On', value: chainName(chainId) },
        )
        return rows
      })()}
      steps={
        review
          ? [
              {
                title: label,
                detail: `Fails without withdrawing unless at least ${formatUnits(review.min, ctx.decimals)} ${tokenSymbol} reaches you.`,
              },
            ]
          : []
      }
      activeIndex={sending ? 0 : -1}
      complete={tx.settled}
      busy={busy}
      status={
        !review ? (
          'Checking what you can withdraw…'
        ) : tx.notice ? (
          tx.notice
        ) : tx.phase === 'receipt' ? (
          <>
            Waiting for confirmation
            {txUrl ? (
              <>
                {' — '}
                <a
                  href={txUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline underline-offset-2"
                >
                  view transaction
                </a>
              </>
            ) : null}
          </>
        ) : undefined
      }
      error={tx.error}
      start={handleConfirm}
      next={tx.stopped ? { label: 'Retry', onClick: handleConfirm } : null}
    >
      <p className="text-xs text-smoke-700">
        The amount you receive is shown after the 2.5% withdrawal fee.
      </p>
    </TxProgress>
  ) : null

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="btn-secondary min-h-[40px] px-4 text-sm"
      >
        {label}
      </button>
    )
  }

  if (tx.phase === 'done') {
    return (
      <div className="rounded-xl border border-smoke-200 p-4 max-sm:rounded-none max-sm:border-x-0 max-sm:border-b-0 max-sm:px-0 max-sm:pb-0">
        <p className="text-sm font-medium text-ink">
          Funds sent to your wallet.
        </p>
        <div className="mt-2 flex gap-3 text-sm font-semibold">
          {txUrl ? (
            <a
              href={txUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-bluebs-600 underline underline-offset-2 hover:text-bluebs-700"
            >
              View transaction
            </a>
          ) : null}
          <button
            onClick={closeAndReset}
            className="text-smoke-700 hover:text-ink"
          >
            Done
          </button>
        </div>
        {dialog}
      </div>
    )
  }

  return (
    <div className="rounded-xl border border-smoke-200 p-4 max-sm:rounded-none max-sm:border-x-0 max-sm:border-b-0 max-sm:px-0 max-sm:pb-0">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-sm font-medium text-ink">{label}</span>
        <button
          onClick={closeAndReset}
          disabled={busy}
          className="text-xs font-medium text-smoke-700 hover:text-ink disabled:opacity-50"
        >
          Cancel
        </button>
      </div>

      <label className="mt-3 block">
        <span className="field-label">Amount</span>
        <div className="input-well mt-1.5 flex items-center px-4">
          <input
            type="text"
            inputMode="decimal"
            autoComplete="off"
            value={amount}
            onChange={e => {
              setAmount(e.target.value)
              // Inputs-unchanged: editing invalidates the reviewed quote.
              setReview(null)
              setFlowError(null)
            }}
            placeholder="0"
            disabled={busy}
            aria-label={`Amount in ${amountLabel}`}
            className="min-h-[44px] w-full bg-transparent text-lg font-medium outline-none placeholder:text-smoke-500 disabled:cursor-not-allowed"
          />
          <span className="ml-2 shrink-0 text-sm font-medium text-smoke-700">
            {amountLabel}
          </span>
          <button
            onClick={() => {
              const max = tokenKeyed
                ? bigintMin(line.remaining, balance)
                : line.remaining
              setAmount(formatUnits(max, decimals))
              setReview(null)
              setFlowError(null)
            }}
            disabled={busy}
            className="btn-secondary ml-3 px-2.5 py-0.5 text-[11px]"
          >
            Max
          </button>
        </div>
      </label>

      {lines.length > 1 ? (
        <label className="mt-2 block">
          <span className="field-label">Denominated in</span>
          <select
            value={currency}
            disabled={busy}
            onChange={e => {
              setCurrency(Number(e.target.value))
              setReview(null)
              setFlowError(null)
            }}
            className="input-well select-caret mt-1.5 block min-h-[40px] w-auto max-w-full px-3 pr-9 text-sm"
          >
            {lines.map(l => (
              <option key={l.currency} value={l.currency}>
                {currencyLabel(l.currency, ctx, tokenSymbol)}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      <p className="mt-2 text-xs text-smoke-700">
        {formatTokenAmount(line.remaining, decimals)} {amountLabel} still
        available
        {!tokenKeyed
          ? ` — amounts in ${amountLabel} are paid out in ${tokenSymbol} at the current price`
          : ''}
        .
      </p>

      <button
        onClick={handleReview}
        disabled={busy || (isConnected && parsedAmount <= 0n)}
        className="btn-primary mt-3 min-h-[44px] w-full text-sm"
      >
        {!isConnected ? 'Sign in to continue' : 'Withdraw'}
      </button>

      <TxError
        error={excessDecimals(amount, decimals) ? `Enter an amount with at most ${decimals} decimal places.` : flowError}
        className="mt-2 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700"
      />
      {dialog}
    </div>
  )
}
