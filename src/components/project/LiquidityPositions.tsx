'use client'

import { legacyClaimFeesKey, legacyRemoveLpKey } from '@/lib/legacy-intents'
import { liquidityIntent, ReviewLineError } from '@bananapus/nana-sdk-core/review'
import { useKeptQuery } from '@/hooks/useKeptQuery'

import { projectDisplayQuery } from '@/lib/project-display-queries'
import {
  buildCollectUniswapV4FeesTx,
  readUniswapV4PositionFees,
} from '@bananapus/nana-sdk-core/v6'
import { JB_CHAINS, type JBChainId } from '@bananapus/nana-sdk-core'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useState } from 'react'
import ReactDOM from 'react-dom'
import { decodeFunctionData, type Address, type Hex, type PublicClient } from 'viem'
import { usePublicClient } from 'wagmi'
import { ChainIcon } from '@/components/ChainIcon'
import { chainName } from '@/lib/urn'
import { ErrorNote } from '@/components/ui/TxError'
import { TxProgress, type TxConfirmRow } from '@/components/ui/TxProgress'
import { reviewedCall, useReviewedAction } from '@/hooks/useReviewedAction'
import { useViewedAccount } from '@/hooks/useViewedAccount'
import { formatTokenAmount } from '@/lib/format'
import { POSITION_MANAGER_BY_CHAIN } from '@/lib/uniswap-v4'
import { swapDeadline } from '@/lib/safe-connector'
import {
  buildModifyLiquiditiesRequest,
  buildRemoveLiquidityUnlockData,
  retainedFloor,
} from '@/lib/transaction-builders'
import {
  readMovableLpPositions,
  readUserLpPositions,
  resolveMarket,
  type MarketResult,
  type MovableLpPosition,
  type UserLpPosition,
} from './MarketSection'
import { liquidityMovePlan, poolSqrtPriceX96, readMovablePosition } from '@/lib/buyback-pool-migration'
import { EditPositionPanel } from './EditPositionPanel'
import { MarketEditPanel } from './MarketEditPanel'
import {
  buildCollectMarketFeesUnlockData,
  groupMarketPositions,
  type MarketSides,
  type PositionGroup,
} from '@/lib/market-liquidity'
import { useCashOutFloor } from '@/hooks/useCashOutFloor'
import { PERSIST } from '@/lib/query-persist'

type Pool = Extract<MarketResult, { status: 'pool' }>

export interface UserLpSummary {
  pool: Pool | null
  positionManager: Address | null
  positions: UserLpPosition[]
  /** Totals across the wallet's positions in this pool. */
  pairFees: bigint
  tokenFees: bigint
  feesByToken: Record<string, { pairFees: bigint; tokenFees: bigint } | null>
  isLoading: boolean
  isError: boolean
  refresh: () => void
}

/**
 * The connected wallet's positions in a project's pool on one chain, with the
 * fees each has accrued. Keyed so the You table and the Market panel share one
 * pool scan rather than each running their own.
 */
export function useUserLpSummary(
  chainId: JBChainId,
  projectId: number,
  holder: Address | undefined,
): UserLpSummary {
  const client = usePublicClient({ chainId }) as PublicClient | undefined
  const queryClient = useQueryClient()
  const nativeSymbol = JB_CHAINS[chainId]?.nativeTokenSymbol ?? 'ETH'
  const positionManager = POSITION_MANAGER_BY_CHAIN[chainId] ?? null

  const market = useKeptQuery(projectDisplayQuery(queryClient, {
    staleTime: 60000,
    queryKey: ['market', chainId, projectId],
    meta: PERSIST,
    enabled: !!client,

    retry: 1,
    queryFn: (reader) => resolveMarket(client!, chainId, projectId, nativeSymbol, reader),
  }))
  const pool: Pool | null =
    market.data?.status === 'pool' ? (market.data as Pool) : null

  const positions = useQuery({
    queryKey: ['userLpPositions', chainId, pool?.poolId, holder?.toLowerCase()],
    enabled: !!client && !!pool && !!holder,
    retry: 0,
    staleTime: 30_000,
    queryFn: ({ signal }) => readUserLpPositions(client!, chainId, pool!, holder!, signal),
  })

  const fees = useQuery({
    queryKey: [
      'userLpFees',
      chainId,
      pool?.poolId,
      (positions.data ?? []).map(p => p.tokenId.toString()).join(','),
    ],
    enabled: !!client && !!pool && !!positionManager && !!positions.data?.length,
    retry: 0,
    staleTime: 30_000,
    queryFn: async () => {
      const entries = await Promise.all(
        (positions.data ?? []).map(async position => {
          const owed = await readUniswapV4PositionFees(client!, {
            chainId,
            poolId: pool!.poolId,
            positionManager: positionManager!,
            tokenId: position.tokenId,
            tickLower: position.tickLower,
            tickUpper: position.tickUpper,
          }).catch(() => null)
          if (!owed) return [position.tokenId.toString(), null] as const
          return [
            position.tokenId.toString(),
            {
              pairFees: pool!.pairIsC0 ? owed.amount0 : owed.amount1,
              tokenFees: pool!.pairIsC0 ? owed.amount1 : owed.amount0,
            },
          ] as const
        }),
      )
      return Object.fromEntries(entries)
    },
  })

  const feesByToken = fees.data ?? {}
  let pairFees = 0n
  let tokenFees = 0n
  for (const owed of Object.values(feesByToken)) {
    if (!owed) continue
    pairFees += owed.pairFees
    tokenFees += owed.tokenFees
  }

  return {
    pool,
    positionManager,
    positions: positions.data ?? [],
    pairFees,
    tokenFees,
    feesByToken,
    isLoading: market.isLoading || positions.isLoading,
    isError: positions.isError,
    refresh: () => {
      void positions.refetch()
      void fees.refetch()
    },
  }
}

const POSITION_MANAGER_ABI = [
  {
    type: 'function',
    name: 'modifyLiquidities',
    stateMutability: 'payable',
    inputs: [
      { name: 'unlockData', type: 'bytes' },
      { name: 'deadline', type: 'uint256' },
    ],
    outputs: [],
  },
] as const

/** Pull the unlockData back out of an SDK-encoded call so the send path stays
 *  the one reviewed request builder every other LP step uses. */
function unlockDataOf(data: Hex): Hex {
  const call = decodeFunctionData({ abi: POSITION_MANAGER_ABI, data })
  return call.args[0] as Hex
}

/**
 * The connected wallet's own LP positions across every project chain, in one
 * table (the hierarchy juicescan and revnet.money share): Chain | Position |
 * Holdings | Unclaimed fees | Lifetime fees | actions. Each chain contributes
 * its own row group so one slow or failing scan never blanks the others.
 *
 * Fees shown are CLAIMABLE NOW, not lifetime earnings — the pool rewrites a
 * position's fee checkpoint on every collect.
 */
export function LiquidityPositions({
  chains,
  sym,
  onChanged,
}: {
  chains: { chainId: JBChainId; projectId: number }[]
  sym: string
  onChanged?: () => void
}) {
  const { address, isViewAs } = useViewedAccount()
  // Per-chain scan outcomes reported up by the row groups, so the aggregate
  // empty state is knowable without lifting each chain's queries out of them.
  const [scan, setScan] = useState<Record<string, number | 'loading' | 'error'>>({})
  // The edit panel portals here, BELOW the scroll wrapper — as a table row it
  // would inherit the table's full scrollable width and blow the modal out.
  const [panelHost, setPanelHost] = useState<HTMLDivElement | null>(null)
  const onStatus = useCallback(
    (key: number | string, status: number | 'loading' | 'error') => {
      setScan(current =>
        current[key] === status ? current : { ...current, [key]: status },
      )
    },
    [],
  )
  if (!address || !chains.length) return null
  // Empty only when every scan, the retired-pool one included, answered with nothing.
  const allEmpty = chains.every(chain => scan[chain.chainId] === 0 && scan[`retired:${chain.chainId}`] === 0)

  return (
    <div>
      {chains.map(chain => (
        <MovableLpRows key={chain.chainId} chainId={chain.chainId} projectId={chain.projectId} sym={sym} onStatus={onStatus} />
      ))}
      {allEmpty ? (
        <p className="text-sm text-smoke-500">
          You have no LP positions on any chain.
        </p>
      ) : null}
      {/* Hidden rather than unmounted while empty so the per-chain queries keep
          watching for a position minted elsewhere. */}
      <div className={allEmpty ? 'hidden' : 'overflow-x-auto'}>
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-smoke-500 max-sm:hidden">
              <th className="py-1.5 pr-3 font-normal">Chain</th>
              <th className="py-1.5 pr-3 font-normal">Position</th>
              <th className="py-1.5 pr-3 text-right font-normal">Holdings</th>
              <th className="py-1.5 pr-3 text-right font-normal">Unclaimed fees</th>
              <th className="py-1.5 pr-3 text-right font-normal">Lifetime fees</th>
              <th className="py-1.5 font-normal" />
            </tr>
          </thead>
          <tbody>
            {chains.map(chain => (
              <ChainLpRows
                key={chain.chainId}
                chainId={chain.chainId}
                projectId={chain.projectId}
                sym={sym}
                onChanged={onChanged}
                onStatus={onStatus}
                panelHost={panelHost}
              />
            ))}
          </tbody>
        </table>
      </div>
      <div ref={setPanelHost} className="min-w-0" />
      {isViewAs ? (
        <p className="mt-2 text-xs text-smoke-500">
          You&apos;re viewing another account. Connect as it to claim, edit,
          or remove.
        </p>
      ) : null}
    </div>
  )
}

/**
 * The wallet's positions still in a pool the project's buyback has left, each moved into the
 * current pool by one reviewed `modifyLiquidities`.
 */
function MovableLpRows({
  chainId,
  projectId,
  sym,
  onStatus,
}: {
  chainId: JBChainId
  projectId: number
  sym: string
  onStatus: (key: string, status: number | 'loading' | 'error') => void
}) {
  const client = usePublicClient({ chainId }) as PublicClient | undefined
  const { address, connectedAddress, isViewAs } = useViewedAccount()
  const tx = useReviewedAction(chainId)
  const { pool, positionManager } = useUserLpSummary(chainId, projectId, address)
  const [reading, setReading] = useState<bigint | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [started, setStarted] = useState(false)
  const [pending, setPending] = useState<{
    account: Address
    movable: MovableLpPosition
    plan: ReturnType<typeof liquidityMovePlan>
  } | null>(null)
  const movable = useQuery({
    queryKey: ['movableLpPositions', chainId, pool?.poolId, address?.toLowerCase()],
    enabled: !!client && !!pool && !!address,
    retry: 0,
    staleTime: 30_000,
    queryFn: ({ signal }) => readMovableLpPositions(client!, chainId, pool!, address!, signal),
  })
  const enabled = !!client && !!pool && !!address
  useEffect(() => {
    onStatus(`retired:${chainId}`, !enabled ? 0 : movable.isError ? 'error' : (movable.data?.length ?? 'loading'))
  }, [chainId, onStatus, enabled, movable.isError, movable.data?.length])
  if (!client || !pool || !positionManager) return null
  // A failed scan is not "nothing to move".
  if (movable.isError) {
    return (
      <p role="status" className="mb-3 text-xs text-red-700">
        Could not check for liquidity left in the old pool.{' '}
        <button type="button" className="underline" onClick={() => void movable.refetch()}>Try again</button>
      </p>
    )
  }
  if (!movable.data?.length) return null

  const review = async ({ from, position }: MovableLpPosition) => {
    if (!connectedAddress) return
    setError(null)
    setReading(position.tokenId)
    try {
      // Re-read both prices: the burn floors and the new liquidity come from them. The position
      // itself comes from the PositionManager, never the index.
      const [fresh, onchain, toSqrtPriceX96] = await Promise.all([
        readMovableLpPositions(client, chainId, pool, connectedAddress, undefined, true),
        readMovablePosition(client, positionManager, position.tokenId, from.key, connectedAddress),
        poolSqrtPriceX96(client, chainId, pool.key),
      ])
      const current = fresh.find(item => item.position.tokenId === position.tokenId)
      if (!current || current.from.poolId !== from.poolId) {
        throw new Error('This position is no longer owned by your wallet.')
      }
      setStarted(false)
      tx.reset()
      setPending({
        account: connectedAddress,
        movable: { from: current.from, position: { ...current.position, ...onchain } },
        plan: liquidityMovePlan({
          ...onchain,
          to: pool.key,
          fromSqrtPriceX96: current.from.sqrtP,
          toSqrtPriceX96,
          owner: connectedAddress,
        }),
      })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not read this position.')
    } finally {
      setReading(null)
    }
  }

  const run = (frozen: NonNullable<typeof pending>) => {
    setStarted(true)
    void tx.run({
      account: frozen.account,
      calls: [reviewedCall(
        buildModifyLiquiditiesRequest({
          chainId,
          positionManager,
          unlockData: frozen.plan.unlockData,
          deadline: swapDeadline(tx.isSafe),
          value: 0n,
        }),
        { intent: liquidityIntent({ chainId, pool: frozen.movable.from.poolId, positions: [frozen.movable.position.tokenId] }) },
      )],
      // The PositionManager's state again right before sending, as revnet-money does.
      reverify: async () => {
        const fresh = await readMovablePosition(client, positionManager, frozen.movable.position.tokenId, frozen.movable.from.key, frozen.account)
        if (fresh.liquidity !== frozen.movable.position.liquidity) {
          throw new ReviewLineError('This position changed. Review it again before moving it.')
        }
      },
    }).then(done => { if (done) void movable.refetch() })
  }

  const close = () => {
    if (tx.busy) return
    setPending(null)
    setStarted(false)
    tx.dismiss()
  }

  const pairMin = (plan: ReturnType<typeof liquidityMovePlan>) => pool.pairIsC0 ? plan.amount0Minimum : plan.amount1Minimum
  const tokenMin = (plan: ReturnType<typeof liquidityMovePlan>) => pool.pairIsC0 ? plan.amount1Minimum : plan.amount0Minimum
  const complete = started && tx.settled

  return (
    <div className="mb-3 space-y-2">
      {movable.data.map(({ from, position }) => (
        <div
          key={position.tokenId.toString()}
          className="flex flex-wrap items-center justify-between gap-2 border border-smoke-100 px-3 py-2 text-xs text-smoke-700"
        >
          <span className="inline-flex items-center gap-2">
            <ChainIcon chainId={chainId} size={16} />
            Position #{position.tokenId.toString()} is still in the old pool.
          </span>
          <button
            type="button"
            className="btn-secondary min-h-[32px] px-3 text-xs"
            disabled={tx.busy || reading !== null || isViewAs}
            onClick={() => void review({ from, position })}
          >
            {reading === position.tokenId ? 'Reading…' : 'Move to new pool'}
          </button>
        </div>
      ))}
      {error && !pending ? <ErrorNote message={error} /> : null}
      {pending ? (
        <TxProgress
          receiptPending={tx.receiptPending}
          open
          title={complete ? 'Liquidity moved' : 'Move liquidity'}
          rows={[
            { label: 'Position', value: `#${pending.movable.position.tokenId.toString()}`, mono: true },
            {
              label: 'Moves',
              value: (
                <>
                  {formatTokenAmount(pending.movable.position.tokenAmount, 18)} {sym}
                  <span className="block text-xs text-smoke-500">
                    {formatTokenAmount(pending.movable.position.pairAmount, pool.pair.decimals)} {pool.pair.symbol}
                  </span>
                </>
              ),
              strong: true,
            },
            {
              label: 'At least',
              value: (
                <>
                  {formatTokenAmount(tokenMin(pending.plan), 18)} {sym}
                  <span className="block text-xs text-smoke-500">
                    {formatTokenAmount(pairMin(pending.plan), pool.pair.decimals)} {pool.pair.symbol}
                  </span>
                  <span className="block text-xs text-smoke-500">
                    out of the old pool, enforced onchain; leftovers and fees come back to you
                  </span>
                </>
              ),
            },
            { label: 'To', value: pending.account, mono: true },
            { label: 'On', value: chainName(chainId) },
          ]}
          steps={[
            {
              title: 'Move liquidity',
              detail:
                tx.phase === 'simulating'
                  ? 'Checking…'
                  : tx.phase === 'signing'
                    ? 'Confirm in your wallet…'
                    : tx.phase === 'receipt'
                      ? 'Sending…'
                      : undefined,
            },
          ]}
          activeIndex={started ? 0 : -1}
          busy={tx.busy}
          complete={complete}
          status={tx.notice ?? tx.safeNonceGuidance}
          error={tx.error}
          onClose={close}
          start={() => run(pending)}
          next={tx.stopped ? { label: 'Try again', onClick: () => { tx.reset(); void review(pending.movable) } } : null}
        />
      ) : null}
    </div>
  )
}

/**
 * One chain's row group in the spanning positions table: the wallet's
 * positions in that chain's pool, each with claim/edit/remove. The edit
 * panel renders below the table, anchored to its position.
 */
function ChainLpRows({
  chainId,
  projectId,
  sym,
  onChanged,
  onStatus,
  panelHost,
}: {
  chainId: JBChainId
  projectId: number
  sym: string
  onChanged?: () => void
  onStatus: (chainId: number, status: number | 'loading' | 'error') => void
  /** Where the edit panel renders, below the table's scroll wrapper. */
  panelHost: HTMLDivElement | null
}) {
  const client = usePublicClient({ chainId }) as PublicClient | undefined
  const { address, connectedAddress, isViewAs } = useViewedAccount()
  const tx = useReviewedAction(chainId)
  const [error, setError] = useState<string | null>(null)
  const [reviewing, setReviewing] = useState<bigint | null>(null)
  // The write frozen for the confirm dialog: fee claim for one or both sides,
  // or a burn with the freshly re-read amounts behind its onchain minimums.
  // Its positions and recipient are `account`'s, so only that account sends it.
  const [pending, setPending] = useState<
    | { kind: 'claim'; account: Address; positions: UserLpPosition[] }
    | { kind: 'remove'; account: Address; position: UserLpPosition; pairMin: bigint; tokenMin: bigint }
    | null
  >(null)
  const [started, setStarted] = useState(false)
  // The position whose holdings/band are being edited in the panel below, or
  // the market (two sides) being edited or removed.
  const [editing, setEditing] = useState<UserLpPosition | null>(null)
  const [editingMarket, setEditingMarket] = useState<{
    sides: MarketSides
    startEmpty: boolean
  } | null>(null)
  const summary = useUserLpSummary(chainId, projectId, address)
  const { pool, positionManager } = summary
  const { data: floor } = useCashOutFloor(chainId, projectId, !!pool)

  useEffect(() => {
    onStatus(
      chainId,
      summary.isLoading
        ? 'loading'
        : summary.isError
          ? 'error'
          : summary.positions.length,
    )
  }, [chainId, onStatus, summary.isLoading, summary.isError, summary.positions.length])

  const refresh = () => {
    summary.refresh()
    onChanged?.()
  }

  const stage = (next: NonNullable<typeof pending>) => {
    setError(null)
    setStarted(false)
    tx.reset()
    setPending(next)
  }

  const claim = (positions: UserLpPosition[]) => {
    if (!connectedAddress || !pool || !positionManager) return
    stage({ kind: 'claim', account: connectedAddress, positions })
  }

  const runClaim = ({ account, positions }: Extract<NonNullable<typeof pending>, { kind: 'claim' }>) => {
    if (!pool || !positionManager) return
    setStarted(true)
    const unlockData =
      positions.length === 1
        ? unlockDataOf(
            buildCollectUniswapV4FeesTx({
              positionManager,
              tokenId: positions[0].tokenId,
              currency0: pool.key.currency0,
              currency1: pool.key.currency1,
              recipient: account,
              deadline: swapDeadline(tx.isSafe),
            }).data,
          )
        : buildCollectMarketFeesUnlockData(
            pool,
            positions.map(position => position.tokenId),
            account,
          )
    void tx.run({
      account,
      calls: [reviewedCall(
        buildModifyLiquiditiesRequest({
          chainId,
          positionManager,
          unlockData,
          deadline: swapDeadline(tx.isSafe),
          value: 0n,
        }),
        {
          // Its deadline restamps on retry: held as a change to these positions.
          intent: liquidityIntent({ chainId, pool: pool.poolId, positions: positions.map(position => position.tokenId) }),
          legacy: [legacyClaimFeesKey({ chainId, positionManager, account, positions: positions.map(position => position.tokenId) })],
        },
      )],
    })
    refresh()
  }

  // Re-read the position immediately before freezing the burn: the list can sit
  // open while the market moves, and a stale amount must never become the
  // reviewed minimum.
  const remove = async (position: UserLpPosition) => {
    if (!connectedAddress || !client || !pool || !positionManager) return
    setError(null)
    setReviewing(position.tokenId)
    try {
      // The POOL has to be re-read too, not just the position. `pairAmount`/`tokenAmount` are
      // derived from `pool.sqrtP`, and this `pool` comes from the cached ['market', …] query
      // (60s staleTime, PERSIST revalidate tier — worst case restored from a previous
      // session). Refreshing liquidity against a stale price still yields stale amounts, and
      // those become the reviewed 95% minimum: too high reverts at simulation, too low gives
      // weaker sandwich protection than the number on screen says.
      const freshMarket = await resolveMarket(
        client,
        chainId,
        projectId,
        JB_CHAINS[chainId]?.nativeTokenSymbol ?? 'ETH',
      )
      if (freshMarket.status !== 'pool' || freshMarket.poolId !== pool.poolId) {
        throw new Error('The pool changed while this list was open. Reopen it and try again.')
      }
      const fresh = (
        await readUserLpPositions(client, chainId, freshMarket, connectedAddress, undefined, true)
      ).find(p => p.tokenId === position.tokenId)
      if (!fresh) throw new Error('This position is no longer owned by your wallet.')
      stage({
        kind: 'remove',
        account: connectedAddress,
        position: fresh,
        pairMin: retainedFloor(fresh.pairAmount),
        tokenMin: retainedFloor(fresh.tokenAmount),
      })
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Could not remove this position.',
      )
    } finally {
      setReviewing(null)
    }
  }

  const runRemove = (frozen: Extract<NonNullable<typeof pending>, { kind: 'remove' }>) => {
    if (!pool || !positionManager) return
    setStarted(true)
    void tx.run({ account: frozen.account, calls: [reviewedCall(
      buildModifyLiquiditiesRequest({
        chainId,
        positionManager,
        unlockData: buildRemoveLiquidityUnlockData({
          tokenId: frozen.position.tokenId,
          currency0: pool.key.currency0,
          currency1: pool.key.currency1,
          recipient: frozen.account,
          amount0Min: pool.pairIsC0 ? frozen.pairMin : frozen.tokenMin,
          amount1Min: pool.pairIsC0 ? frozen.tokenMin : frozen.pairMin,
        }),
        deadline: swapDeadline(tx.isSafe),
        value: 0n,
      }),
      {
        // Its deadline restamps and its minimums re-read on retry: held as a change to this position.
        intent: liquidityIntent({ chainId, pool: pool.poolId, positions: [frozen.position.tokenId] }),
        legacy: [legacyRemoveLpKey({ chainId, positionManager, tokenId: frozen.position.tokenId, account: frozen.account })],
      },
    )] })
    refresh()
  }

  const closePending = () => {
    if (tx.busy) return
    setPending(null)
    setStarted(false)
    tx.dismiss()
  }

  if (!address) return null

  const chainCell = (
    <td className="whitespace-nowrap py-2 pr-3 max-sm:col-span-2">
      {/* Inline so the auto table layout measures the icon + name; a block flex
          container here reports no min width and the next column overlaps it. */}
      <span className="inline-flex items-center gap-2 text-xs text-smoke-700">
        <ChainIcon chainId={chainId} size={16} />
        {chainName(chainId)}
      </span>
    </td>
  )

  if (summary.isLoading) {
    return (
      <tr className="border-t border-smoke-100 max-sm:grid max-sm:grid-cols-2 max-sm:gap-x-3 max-sm:py-1">
        {chainCell}
        <td colSpan={5} className="py-2 text-xs text-smoke-500 max-sm:col-span-2">
          Reading your positions…
        </td>
      </tr>
    )
  }
  // An incomplete log scan must not read as "you have no positions".
  if (summary.isError) {
    return (
      <tr className="border-t border-smoke-100 max-sm:grid max-sm:grid-cols-2 max-sm:gap-x-3 max-sm:py-1">
        {chainCell}
        <td colSpan={5} className="py-2 text-xs text-red-700 max-sm:col-span-2">
          Could not read your positions on this chain. You may still have
          some.
        </td>
      </tr>
    )
  }
  if (!pool || !positionManager || !summary.positions.length) return null

  const groups = groupMarketPositions(pool, summary.positions)
  const anyBusy =
    tx.busy || reviewing !== null || editing !== null || editingMarket !== null || isViewAs

  const renderSingle = (position: UserLpPosition) => {
        const owed = summary.feesByToken[position.tokenId.toString()]
        const nothingOwed =
          !owed || (owed.pairFees <= 0n && owed.tokenFees <= 0n)
        return (
          <tr
            key={position.tokenId.toString()}
            className="border-t border-smoke-100 align-top max-sm:grid max-sm:grid-cols-2 max-sm:gap-x-3 max-sm:py-1"
          >
            {chainCell}
            <td data-label="Position" className="whitespace-nowrap py-2 pr-3 font-mono text-xs text-ink max-sm:before:block max-sm:before:font-sans max-sm:before:text-smoke-500 max-sm:before:content-[attr(data-label)]">
              #{position.tokenId.toString()}
            </td>
            <td data-label="Holdings" className="whitespace-nowrap py-2 pr-3 text-right text-smoke-700 max-sm:text-left max-sm:before:block max-sm:before:text-xs max-sm:before:text-smoke-500 max-sm:before:content-[attr(data-label)]">
              {formatTokenAmount(position.tokenAmount, 18)} {sym}
              <span className="block text-xs text-smoke-500">
                {formatTokenAmount(position.pairAmount, pool.pair.decimals)}{' '}
                {pool.pair.symbol}
              </span>
            </td>
            <td data-label="Unclaimed fees" className="whitespace-nowrap py-2 pr-3 text-right text-smoke-700 max-sm:text-left max-sm:before:block max-sm:before:text-xs max-sm:before:text-smoke-500 max-sm:before:content-[attr(data-label)]">
              {owed === undefined ? (
                <span className="text-smoke-500">Reading…</span>
              ) : owed === null ? (
                <span className="text-smoke-500">Unavailable</span>
              ) : nothingOwed ? (
                <span className="text-smoke-500">None yet</span>
              ) : (
                <>
                  {formatTokenAmount(owed.tokenFees, 18)} {sym}
                  <span className="block text-xs text-smoke-500">
                    {formatTokenAmount(owed.pairFees, pool.pair.decimals)}{' '}
                    {pool.pair.symbol}
                  </span>
                </>
              )}
            </td>
            <td data-label="Lifetime fees" className="whitespace-nowrap py-2 pr-3 text-right text-smoke-700 max-sm:text-left max-sm:before:block max-sm:before:text-xs max-sm:before:text-smoke-500 max-sm:before:content-[attr(data-label)]">
              {(() => {
                // The pool forgets what a position already took, so
                // lifetime is only knowable where the index has been
                // accumulating it.
                if (position.claimedPairFees === undefined || !owed) {
                  return <span className="text-smoke-500">—</span>
                }
                const lifetimeToken = position.claimedTokenFees! + owed.tokenFees
                const lifetimePair = position.claimedPairFees + owed.pairFees
                if (lifetimeToken <= 0n && lifetimePair <= 0n) {
                  return <span className="text-smoke-500">None yet</span>
                }
                return (
                  <>
                    {formatTokenAmount(lifetimeToken, 18)} {sym}
                    <span className="block text-xs text-smoke-500">
                      {formatTokenAmount(lifetimePair, pool.pair.decimals)}{' '}
                      {pool.pair.symbol}
                    </span>
                  </>
                )
              })()}
            </td>
            <td className="whitespace-nowrap py-2 text-right max-sm:col-span-2 max-sm:whitespace-normal">
              <span className="inline-flex flex-wrap justify-end gap-2">
                <button
                  type="button"
                  className="btn-secondary min-h-[32px] px-3 text-xs"
                  disabled={tx.busy || nothingOwed || isViewAs}
                  onClick={() => claim([position])}
                >
                  Claim fees
                </button>
                <button
                  type="button"
                  className="btn-secondary min-h-[32px] px-3 text-xs"
                  disabled={
                    tx.busy || reviewing !== null || editing !== null || editingMarket !== null || isViewAs
                  }
                  onClick={() => {
                    setError(null)
                    setEditing(position)
                  }}
                >
                  Edit
                </button>
                <button
                  type="button"
                  className="btn-secondary min-h-[32px] px-3 text-xs"
                  disabled={
                    tx.busy || reviewing !== null || editing !== null || editingMarket !== null || isViewAs
                  }
                  onClick={() => void remove(position)}
                >
                  Remove
                </button>
              </span>
            </td>
          </tr>
        )
  }

  // A market: two positions that meet at the price. Holdings and fees are the
  // two sides added up; every action covers both.
  const renderMarket = (group: Extract<PositionGroup, { kind: 'market' }>) => {
    const sides = [group.tokenSide, group.pairSide]
    const owedSides = sides.map(side => summary.feesByToken[side.tokenId.toString()])
    const feesKnown = owedSides.every(owed => owed !== undefined)
    const feesUsable = owedSides.every(owed => !!owed)
    const owedToken = owedSides.reduce((sum, owed) => sum + (owed?.tokenFees ?? 0n), 0n)
    const owedPair = owedSides.reduce((sum, owed) => sum + (owed?.pairFees ?? 0n), 0n)
    const nothingOwed = !feesUsable || (owedToken <= 0n && owedPair <= 0n)
    const tokenHeld = sides.reduce((sum, side) => sum + side.tokenAmount, 0n)
    const pairHeld = sides.reduce((sum, side) => sum + side.pairAmount, 0n)
    const lifetimeKnown = feesUsable && sides.every(side => side.claimedPairFees !== undefined)
    const lifetimeToken = lifetimeKnown
      ? sides.reduce((sum, side) => sum + side.claimedTokenFees!, 0n) + owedToken
      : 0n
    const lifetimePair = lifetimeKnown
      ? sides.reduce((sum, side) => sum + side.claimedPairFees!, 0n) + owedPair
      : 0n
    return (
      <tr
        key={`market:${group.tokenSide.tokenId.toString()}:${group.pairSide.tokenId.toString()}`}
        className="border-t border-smoke-100 align-top max-sm:grid max-sm:grid-cols-2 max-sm:gap-x-3 max-sm:py-1"
      >
        {chainCell}
        <td data-label="Position" className="whitespace-nowrap py-2 pr-3 font-mono text-xs text-ink max-sm:before:block max-sm:before:font-sans max-sm:before:text-smoke-500 max-sm:before:content-[attr(data-label)]">
          Market
          <span className="block text-smoke-500">
            #{group.tokenSide.tokenId.toString()}, #{group.pairSide.tokenId.toString()}
          </span>
        </td>
        <td data-label="Holdings" className="whitespace-nowrap py-2 pr-3 text-right text-smoke-700 max-sm:text-left max-sm:before:block max-sm:before:text-xs max-sm:before:text-smoke-500 max-sm:before:content-[attr(data-label)]">
          {formatTokenAmount(tokenHeld, 18)} {sym}
          <span className="block text-xs text-smoke-500">
            {formatTokenAmount(pairHeld, pool.pair.decimals)} {pool.pair.symbol}
          </span>
        </td>
        <td data-label="Unclaimed fees" className="whitespace-nowrap py-2 pr-3 text-right text-smoke-700 max-sm:text-left max-sm:before:block max-sm:before:text-xs max-sm:before:text-smoke-500 max-sm:before:content-[attr(data-label)]">
          {!feesKnown ? (
            <span className="text-smoke-500">Reading…</span>
          ) : !feesUsable ? (
            <span className="text-smoke-500">Unavailable</span>
          ) : nothingOwed ? (
            <span className="text-smoke-500">None yet</span>
          ) : (
            <>
              {formatTokenAmount(owedToken, 18)} {sym}
              <span className="block text-xs text-smoke-500">
                {formatTokenAmount(owedPair, pool.pair.decimals)} {pool.pair.symbol}
              </span>
            </>
          )}
        </td>
        <td data-label="Lifetime fees" className="whitespace-nowrap py-2 pr-3 text-right text-smoke-700 max-sm:text-left max-sm:before:block max-sm:before:text-xs max-sm:before:text-smoke-500 max-sm:before:content-[attr(data-label)]">
          {!lifetimeKnown ? (
            <span className="text-smoke-500">—</span>
          ) : lifetimeToken <= 0n && lifetimePair <= 0n ? (
            <span className="text-smoke-500">None yet</span>
          ) : (
            <>
              {formatTokenAmount(lifetimeToken, 18)} {sym}
              <span className="block text-xs text-smoke-500">
                {formatTokenAmount(lifetimePair, pool.pair.decimals)} {pool.pair.symbol}
              </span>
            </>
          )}
        </td>
        <td className="whitespace-nowrap py-2 text-right max-sm:col-span-2 max-sm:whitespace-normal">
          <span className="inline-flex flex-wrap justify-end gap-2">
            <button
              type="button"
              className="btn-secondary min-h-[32px] px-3 text-xs"
              disabled={anyBusy || nothingOwed}
              onClick={() => claim(sides)}
            >
              Claim fees
            </button>
            <button
              type="button"
              className="btn-secondary min-h-[32px] px-3 text-xs"
              disabled={anyBusy}
              onClick={() => {
                setError(null)
                setEditingMarket({ sides: group, startEmpty: false })
              }}
            >
              Edit
            </button>
            <button
              type="button"
              className="btn-secondary min-h-[32px] px-3 text-xs"
              disabled={anyBusy}
              onClick={() => {
                setError(null)
                setEditingMarket({ sides: group, startEmpty: true })
              }}
            >
              Remove
            </button>
          </span>
        </td>
      </tr>
    )
  }

  return (
    <>
      {groups.map(group =>
        group.kind === 'single' ? renderSingle(group.position) : renderMarket(group),
      )}
      {/* The panel lives OUTSIDE the scroll wrapper — as a table row it would
          inherit the table's full scrollable width and blow the modal out. */}
      {panelHost && editingMarket && pool
        ? ReactDOM.createPortal(
            <MarketEditPanel
              key={`${editingMarket.sides.tokenSide?.tokenId ?? '-'}:${editingMarket.sides.pairSide?.tokenId ?? '-'}`}
              chainId={chainId}
              projectId={projectId}
              pool={pool}
              positionManager={positionManager}
              sides={editingMarket.sides}
              sym={sym}
              floor={floor ?? null}
              startEmpty={editingMarket.startEmpty}
              onClose={() => setEditingMarket(null)}
              onDone={() => refresh()}
            />,
            panelHost,
          )
        : null}
      {panelHost && editing && pool
        ? ReactDOM.createPortal(
            <EditPositionPanel
              key={editing.tokenId.toString()}
              chainId={chainId}
              projectId={projectId}
              pool={pool}
              positionManager={positionManager}
              position={editing}
              sym={sym}
              floor={floor ?? null}
              onClose={() => setEditing(null)}
              onDone={() => refresh()}
            />,
            panelHost,
          )
        : null}
      {panelHost && error
        ? ReactDOM.createPortal(
            <div className="mt-2">
              <ErrorNote message={error} />
            </div>,
            panelHost,
          )
        : null}
      {/* A <dialog> cannot sit inside <tbody>; it goes out with the panels. */}
      {panelHost && pending && connectedAddress
        ? ReactDOM.createPortal(
            (() => {
              const pairLine = (value: bigint) => (
                <span className="block text-xs text-smoke-500">
                  {formatTokenAmount(value, pool.pair.decimals)} {pool.pair.symbol}
                </span>
              )
              const complete = started && tx.settled
              const rows: TxConfirmRow[] = []
              if (pending.kind === 'claim') {
                const owedToken = pending.positions.reduce(
                  (sum, p) => sum + (summary.feesByToken[p.tokenId.toString()]?.tokenFees ?? 0n),
                  0n,
                )
                const owedPair = pending.positions.reduce(
                  (sum, p) => sum + (summary.feesByToken[p.tokenId.toString()]?.pairFees ?? 0n),
                  0n,
                )
                rows.push({
                  label: 'Position',
                  value: pending.positions.map(p => `#${p.tokenId.toString()}`).join(' and '),
                  mono: true,
                })
                rows.push({
                  label: 'Claims',
                  value: (
                    <>
                      {formatTokenAmount(owedToken, 18)} {sym}
                      {pairLine(owedPair)}
                    </>
                  ),
                  strong: true,
                })
              } else {
                rows.push({
                  label: 'Position',
                  value: `#${pending.position.tokenId.toString()}`,
                  mono: true,
                })
                rows.push({
                  label: 'Removes',
                  value: (
                    <>
                      {formatTokenAmount(pending.position.tokenAmount, 18)} {sym}
                      {pairLine(pending.position.pairAmount)}
                    </>
                  ),
                  strong: true,
                })
                rows.push({
                  label: 'At least',
                  value: (
                    <>
                      {formatTokenAmount(pending.tokenMin, 18)} {sym}
                      {pairLine(pending.pairMin)}
                      <span className="block text-xs text-smoke-500">
                        95% minimum, enforced onchain
                      </span>
                    </>
                  ),
                })
              }
              rows.push({ label: 'To', value: pending.account, mono: true })
              rows.push({ label: 'On', value: chainName(chainId) })
              return (
                <TxProgress
                  receiptPending={tx.receiptPending}
                  open
                  title={
                    pending.kind === 'claim'
                      ? complete
                        ? 'Fees claimed'
                        : 'Claim fees'
                      : complete
                        ? 'Liquidity removed'
                        : 'Remove liquidity'
                  }
                  rows={rows}
                  steps={[
                    {
                      title: pending.kind === 'claim' ? 'Claim fees' : 'Remove liquidity',
                      detail:
                        tx.phase === 'simulating'
                          ? 'Checking…'
                          : tx.phase === 'signing'
                            ? 'Confirm in your wallet…'
                            : tx.phase === 'receipt'
                              ? 'Sending…'
                              : undefined,
                    },
                  ]}
                  activeIndex={started ? 0 : -1}
                  busy={tx.busy}
                  complete={complete}
                  status={tx.notice ?? tx.safeNonceGuidance}
                  error={tx.error}
                  onClose={closePending}
                  start={() => { if (pending.kind === 'claim') runClaim(pending); else runRemove(pending) }}
                  next={tx.stopped ? { label: 'Try again', onClick: () => { tx.reset(); if (pending.kind === 'claim') runClaim(pending); else runRemove(pending) } } : null}
                />
              )
            })(),
            panelHost,
          )
        : null}
      {panelHost && !pending && reviewing !== null
        ? ReactDOM.createPortal(
            <TxProgress
              open
              preparing
              title="Remove liquidity"
              steps={[]}
              activeIndex={-1}
              busy
              status="Reading the pool and your position…"
              onClose={() => undefined}
            />,
            panelHost,
          )
        : null}
    </>
  )
}
