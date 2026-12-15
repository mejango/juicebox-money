'use client'

import { TxProgress, type TxConfirmRow } from '@/components/ui/TxProgress'
import { withFailedStep, withUnconfirmedStep } from '@/components/ui/TxSteps'
import { JB_CHAINS, type JBChainId } from '@bananapus/nana-sdk-core'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useMemo, useRef, useState } from 'react'
import { erc20Abi, formatUnits, type Address, type PublicClient } from 'viem'
import { usePublicClient } from 'wagmi'
import { TxError } from '@/components/ui/TxError'
import { reviewedCall, useReviewedAction } from '@/hooks/useReviewedAction'
import { liquidityIntent } from '@bananapus/nana-sdk-core/review'
import { legacyEditMarketKeys } from '@/lib/legacy-intents'
import { useStepRun, type StepRunAction } from '@/hooks/useStepRun'
import { useViewedAccount } from '@/hooks/useViewedAccount'
import { bandPrices, liquidityShortfall } from '@/lib/edit-liquidity'
import { FlowError, shortError } from '@/lib/errors'
import { formatTokenAmount } from '@/lib/format'
import {
  buildMarketEdit,
  marketEditStillFits,
  type MarketCorridor,
  type MarketEditPlan,
  type MarketSideEdit,
  type MarketSides,
} from '@/lib/market-liquidity'
import {
  LIQUIDITY_BATCH_PROPOSED,
  liquidityBatchApplies,
  proposeLiquidityBatch,
} from '@/lib/liquidity-safe-batch'
import { isSafeConnection, swapDeadline } from '@/lib/safe-connector'
import {
  buildModifyLiquiditiesRequest,
} from '@/lib/transaction-builders'
import { wagmiConfig } from '@/providers/Providers'
import { SAFE_ONE_PROPOSAL_INTRO } from '@/lib/tx-lines'
import { chainName } from '@/lib/urn'
import { buildPlan, liquidityStepCalls, type Step } from './AddLiquidityFlow'
import { formatPrice } from './chartUtils'
import { LiquidityRangePreview } from './LiquidityRangePreview'
import {
  readUserLpPositions,
  resolveMarket,
  type MarketResult,
  type UserLpPosition,
} from './MarketSection'

type Pool = Extract<MarketResult, { status: 'pool' }>

const SIDE_VERB: Record<MarketSideEdit['kind'], string> = {
  increase: 'tops up',
  decrease: 'frees part of',
  remove: 'removes',
  move: 're-fits',
  mint: 'mints',
  keep: 'keeps',
}

type Reviewed = {
  account: Address
  pool: Pool
  plan: MarketEditPlan
  steps: Step[]
  /** The write hold key: a change to these positions in this pool. */
  intent: string
  /** The keys the last release built for this action (legacy-intents). */
  legacy: string[]
}

function parseAmount(text: string, decimals: number, symbol: string): bigint {
  const trimmed = text.trim()
  if (trimmed === '') return 0n
  try {
    const amount = BigInt(Math.round(Number(trimmed) * 10 ** Math.min(decimals, 6)))
    if (!Number.isFinite(Number(trimmed)) || amount < 0n) throw new Error()
    // Exact parse for the full decimals; the float above only validates.
    const [whole, fraction = ''] = trimmed.split('.')
    return BigInt(whole || '0') * 10n ** BigInt(decimals) + BigInt((fraction + '0'.repeat(decimals)).slice(0, decimals))
  } catch {
    throw new FlowError(`Enter a valid ${symbol} amount.`)
  }
}

/** Whether either side's band no longer matches the corridor: the stage moved the ceiling or the floor. */
function corridorMoved(pool: Pool, sides: MarketSides, corridor: MarketCorridor): boolean {
  const off = (actual: number, expected: number) => Math.abs(actual - expected) / expected > 0.005
  if (sides.tokenSide) {
    const band = bandPrices(pool, sides.tokenSide.tickLower, sides.tokenSide.tickUpper)
    if (off(band.max, corridor.ceiling)) return true
  }
  if (sides.pairSide) {
    const band = bandPrices(pool, sides.pairSide.tickLower, sides.pairSide.tickUpper)
    if (off(band.min, corridor.floor)) return true
  }
  return false
}

/**
 * Edit a market: what each side holds, and whether both sides get re-fit to
 * the corridor as it stands now. Each side is its own position, so a change
 * on one side never burns the other. Approvals a top-up needs are queued
 * ahead of the edit as reviewed transactions, the plan is sized from a fresh
 * pool and position read at review time, and it is re-checked right before
 * the wallet asks.
 */
export function MarketEditPanel({
  chainId,
  projectId,
  pool,
  positionManager,
  sides,
  sym,
  floor,
  startEmpty = false,
  onClose,
  onDone,
}: {
  chainId: JBChainId
  projectId: number
  pool: Pool
  positionManager: Address
  sides: MarketSides
  sym: string
  floor: number | null
  /** Open with both sides at 0 — the market's Remove action. */
  startEmpty?: boolean
  onClose: () => void
  onDone: (hash: `0x${string}` | null) => void
}) {
  const client = usePublicClient({ chainId }) as PublicClient | undefined
  const { connectedAddress, isViewAs } = useViewedAccount()
  const tx = useReviewedAction(chainId)
  const queryClient = useQueryClient()
  const nativeSymbol = JB_CHAINS[chainId]?.nativeTokenSymbol ?? 'ETH'
  const pairSym = pool.pair.symbol
  const pairDec = pool.pair.decimals
  const projectToken = pool.pairIsC0 ? pool.key.currency1 : pool.key.currency0
  const corridor = useMemo<MarketCorridor | null>(
    () => (floor && pool.issuance && pool.issuance > floor ? { floor, ceiling: pool.issuance } : null),
    [floor, pool.issuance],
  )

  const [tokText, setTokText] = useState(
    startEmpty ? '0' : formatUnits(sides.tokenSide?.tokenAmount ?? 0n, 18),
  )
  const [pairText, setPairText] = useState(
    startEmpty ? '0' : formatUnits(sides.pairSide?.pairAmount ?? 0n, pairDec),
  )
  const moved = corridor ? corridorMoved(pool, sides, corridor) : false
  const [refit, setRefit] = useState(moved)
  const [reviewed, setReviewed] = useState<Reviewed | null>(null)
  const [reviewError, setReviewError] = useState<string | null>(null)
  const [quoting, setQuoting] = useState(false)
  const [done, setDone] = useState<`0x${string}` | null>(null)
  // The Safe-app batch path: one proposal instead of the step-by-step run.
  const [batchProposed, setBatchProposed] = useState(false)
  const [batchError, setBatchError] = useState<string | null>(null)

  const planRef = useRef<Reviewed | null>(null)

  const balances = useQuery({
    queryKey: ['lpEditBalances', chainId, pool.poolId, connectedAddress],
    enabled: !!client && !!connectedAddress,
    queryFn: async () => {
      const [tok, pair] = await Promise.all([
        client!.readContract({
          address: projectToken,
          abi: erc20Abi,
          functionName: 'balanceOf',
          args: [connectedAddress!],
        }) as Promise<bigint>,
        pool.pair.isNative
          ? client!.getBalance({ address: connectedAddress! })
          : (client!.readContract({
              address: pool.pair.tokenOrig,
              abi: erc20Abi,
              functionName: 'balanceOf',
              args: [connectedAddress!],
            }) as Promise<bigint>),
      ])
      return { tok, pair }
    },
  })

  const labelFor = useCallback(
    (token: Address): string =>
      token.toLowerCase() === projectToken.toLowerCase() ? sym : pairSym,
    [projectToken, sym, pairSym],
  )

  const preview = useMemo(() => {
    if (!corridor) return null
    try {
      return buildMarketEdit({
        pool,
        sides,
        targets: {
          tokenAmount: parseAmount(tokText, 18, sym),
          pairAmount: parseAmount(pairText, pairDec, pairSym),
        },
        corridor,
        refit,
        account: connectedAddress ?? '0x0000000000000000000000000000000000000000',
      })
    } catch {
      return null
    }
  }, [corridor, tokText, pairText, refit, pool, sides, connectedAddress, sym, pairSym, pairDec])

  // Fresh pool and both positions, read together so neither is sized stale.
  const readLive = async (account: Address) => {
    const market = await resolveMarket(client!, chainId, projectId, nativeSymbol)
    if (market.status !== 'pool' || market.poolId !== pool.poolId) {
      throw new FlowError('The pool changed while this list was open. Reopen it and try again.')
    }
    const positions = await readUserLpPositions(client!, chainId, market, account, undefined, true)
    const find = (side: UserLpPosition | null) =>
      side ? (positions.find(p => p.tokenId === side.tokenId) ?? null) : null
    const fresh: MarketSides = { tokenSide: find(sides.tokenSide), pairSide: find(sides.pairSide) }
    if ((sides.tokenSide && !fresh.tokenSide) || (sides.pairSide && !fresh.pairSide)) {
      throw new FlowError('A position in this market is no longer owned by your wallet.')
    }
    return { market, fresh, positions }
  }

  const handleReview = async () => {
    if (!connectedAddress || !client || busy || !corridor) return
    setReviewError(null)
    setQuoting(true)
    try {
      const tokenAmount = parseAmount(tokText, 18, sym)
      const pairAmount = parseAmount(pairText, pairDec, pairSym)
      const { market, fresh } = await readLive(connectedAddress)
      const plan = buildMarketEdit({
        pool: market,
        sides: fresh,
        targets: { tokenAmount, pairAmount },
        corridor,
        refit,
        account: connectedAddress,
      })
      const held = balances.data ?? (await balances.refetch()).data
      // A re-fit pays in its whole cap and takes the rest back, so the wallet must hold the cap.
      const paysCap = plan.token?.kind === 'move' || plan.pair?.kind === 'move'
      const short = liquidityShortfall(plan, paysCap, held && { token: held.tok, pair: held.pair })
      if (short === 'unread') throw new FlowError('Could not read your wallet balances.')
      if (short) throw new FlowError(`That's more ${short === 'token' ? sym : pairSym} than your balance.`)
      const steps = await buildPlan(
        client,
        connectedAddress,
        positionManager,
        { erc20: plan.erc20 },
        labelFor,
        'Edit the market',
      )
      // A change to the market's positions in this pool, whatever targets or re-fit.
      // Pool-wide (no positions), as revnet keys a market edit: it conflicts with the same actions in both apps.
      const built: Reviewed = {
        account: connectedAddress, pool: market, plan, steps,
        intent: liquidityIntent({ chainId, pool: market.poolId, positions: [] }),
        legacy: legacyEditMarketKeys({ chainId, positionManager, pool: market.poolId, account: connectedAddress, tokText, pairText, refit }),
      }
      replaceReviewed(built)
    } catch (e) {
      setReviewError(
        e instanceof FlowError ? e.message : e instanceof Error ? shortError(e) : 'Something went wrong.',
      )
    } finally {
      setQuoting(false)
    }
  }

  // The run: its approvals, then the edit. The edit simulates on the block
  // the last approval landed in, or a lagging RPC rejects it on allowance.
  const runAction = useCallback(
    (steps: readonly Step[]): StepRunAction | null => {
      const p = planRef.current
      if (!p) return null
      // Everything that touches funds is frozen inside unlockData; only the
      // deadline is stamped when the run starts.
      const edit = reviewedCall(buildModifyLiquiditiesRequest({
        chainId,
        positionManager,
        unlockData: p.plan.unlockData,
        deadline: swapDeadline(isSafeConnection(wagmiConfig)),
        value: p.plan.value,
      }), {
        // Its deadline restamps and a fresh plan re-prices it: held as a change to these positions.
        intent: p.intent,
        legacy: p.legacy,
      })
      // The recipient is baked into unlockData: every step, approvals
      // included, sends only from the account the plan was reviewed for.
      return {
        account: p.account,
        scope: `jbm:liquidity:${p.intent}`,
        calls: liquidityStepCalls(steps, { chainId, positionManager, intent: p.intent }, edit),
        description: describeMarketEdit(p.pool, p.plan, sym),
        reverify: async () => {
          if (!client) return
          const { market, positions } = await readLive(p.account)
          const problem = marketEditStillFits(p.plan, {
            sqrtP: market.sqrtP,
            liquidityOf: id => positions.find(pos => pos.tokenId === id)?.liquidity,
          })
          if (problem) throw new FlowError(problem)
        },
      }
    },
    // readLive closes over stable props; the plan itself is read from the ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [chainId, positionManager, client, sym],
  )

  // Each step once the one before it confirms.
  const run = useStepRun<Step>({
    tx,
    send: tx.run,
    action: runAction,
    onFinish: hash => {
      setDone(hash)
      void queryClient.invalidateQueries({ queryKey: ['userLpPositions'] })
      void queryClient.invalidateQueries({ queryKey: ['userLpFees'] })
      void queryClient.invalidateQueries({ queryKey: ['market'] })
      onDone(hash)
    },
  })

  const busy = quoting || run.running || tx.busy
  const editing = busy || reviewed !== null

  /** Replace or drop the reviewed plan; a run through the old one goes with it. */
  const replaceReviewed = (next: Reviewed | null) => {
    run.clear()
    planRef.current = next
    setReviewed(next)
  }

  // ponytail: Safe app only; other EIP-5792 wallets keep the sequential path.
  const runBatch = (p: Reviewed) =>
    run.hold(async () => {
      setBatchError(null)
      try {
        const { market, positions } = await readLive(p.account)
        const problem = marketEditStillFits(p.plan, {
          sqrtP: market.sqrtP,
          liquidityOf: id => positions.find(pos => pos.tokenId === id)?.liquidity,
        })
        if (problem) throw new FlowError(problem)
        await proposeLiquidityBatch({
          chainId,
          account: p.account,
          positionManager,
          steps: p.steps,
          unlockData: p.plan.unlockData,
          value: p.plan.value,
          title: 'Edit the market',
          intent: p.intent,
          legacy: p.legacy,
        })
        setBatchProposed(true)
      } catch (e) {
        setBatchError(
          e instanceof FlowError ? e.message : e instanceof Error ? shortError(e) : 'Could not propose the batch.',
        )
      }
    })

  const startRun = () => {
    if (!reviewed || run.isRunning()) return
    if (liquidityBatchApplies(reviewed.steps)) {
      void runBatch(reviewed)
      return
    }
    // A run that could not be prepared (the review failed to load) says why; Retry starts it again.
    run.start(reviewed.steps).catch(e => setBatchError(e instanceof Error ? shortError(e) : 'Could not start the review.'))
  }

  const resume = () => {
    if (!reviewed || run.isRunning()) return
    run.resume(reviewed.steps)
  }

  const back = () => {
    tx.dismiss()
    replaceReviewed(null)
    setBatchProposed(false)
    setBatchError(null)
    setReviewError(null)
  }

  const amountsText = (token: bigint, pair: bigint) =>
    [
      token > 0n ? `${formatTokenAmount(token, 18)} ${sym}` : null,
      pair > 0n ? `${formatTokenAmount(pair, pairDec)} ${pairSym}` : null,
    ]
      .filter(Boolean)
      .join(' + ')
  const positive = (amount: bigint) => (amount > 0n ? amount : 0n)
  const sideLine = (side: MarketSideEdit | null, own: 'token' | 'pair') => {
    if (!side) return null
    const symbol = own === 'token' ? sym : pairSym
    const decimals = own === 'token' ? 18 : pairDec
    const id = side.tokenId !== null ? ` #${side.tokenId.toString()}` : ''
    return `${SIDE_VERB[side.kind]}${id}, holds ~${formatTokenAmount(side.holding, decimals)} ${symbol}`
  }
  const ids = [sides.tokenSide, sides.pairSide]
    .filter((side): side is UserLpPosition => side !== null)
    .map(side => `#${side.tokenId.toString()}`)
    .join(' + ')
  const inWallet = (amount: bigint | undefined, decimals: number, symbol: string) =>
    amount == null ? null : (
      <span className="mt-1 block text-right text-xs text-smoke-500">
        {formatTokenAmount(amount, decimals)} {symbol} in wallet
      </span>
    )

  const reviewRows = (r: Reviewed): TxConfirmRow[] => {
    const rows: TxConfirmRow[] = [
      { label: 'Market', value: `${ids} on ${chainName(chainId)}` },
      // Without a re-fit the bands keep their ticks, which the current corridor may not describe.
      r.plan.refit
        ? {
            label: 'Corridor',
            value: `${corridor ? `${formatPrice(corridor.floor)} – ${formatPrice(corridor.ceiling)} ${pairSym}/${sym}` : '—'} (re-fit)`,
          }
        : { label: 'Bands', value: 'Kept as they are' },
    ]
    if (r.plan.token) rows.push({ label: `${sym} side`, value: sideLine(r.plan.token, 'token') })
    if (r.plan.pair) rows.push({ label: `${pairSym} side`, value: sideLine(r.plan.pair, 'pair') })
    if (r.plan.tokenFlow > 0n || r.plan.pairFlow > 0n) {
      rows.push({
        label: 'From your wallet',
        value: amountsText(positive(r.plan.tokenFlow), positive(r.plan.pairFlow)),
      })
    }
    rows.push({
      label: 'Back to your wallet',
      value:
        r.plan.tokenFlow < 0n || r.plan.pairFlow < 0n
          ? `${amountsText(positive(-r.plan.tokenFlow), positive(-r.plan.pairFlow))} + unclaimed fees`
          : 'Unclaimed fees',
    })
    if (r.plan.tokenFunding > 0n || r.plan.pairFunding > 0n) {
      rows.push({
        label: 'Authorizes up to',
        value: `${amountsText(r.plan.tokenFunding, r.plan.pairFunding)} (1% price headroom)`,
      })
    }
    if (r.plan.tokenMinimum > 0n || r.plan.pairMinimum > 0n) {
      rows.push({
        label: 'Enforced onchain',
        value: `Removed liquidity pays at least ${amountsText(r.plan.tokenMinimum, r.plan.pairMinimum)} (95% floors)`,
      })
    }
    return rows
  }

  const stopped = run.stoppedOn(reviewed?.steps)
  const dialog = reviewed || quoting ? (
    <TxProgress
      receiptPending={tx.receiptPending}
      open
      preparing={!reviewed}
      title={batchProposed || run.proposed ? 'Proposed to Safe' : done ? 'Market updated' : 'Confirm edit'}
      rows={reviewed ? reviewRows(reviewed) : []}
      steps={withUnconfirmedStep(
        withFailedStep(
        (reviewed?.steps ?? []).map((step, index) => ({ key: `${step.kind}:${index}`, title: step.label })),
        run.index,
        stopped && tx.stopped,
      ),
        run.index,
        tx.phase === 'held',
      )}
      activeIndex={run.running || stopped ? run.index : -1}
      stepsIntro={
        reviewed && liquidityBatchApplies(reviewed.steps)
          ? SAFE_ONE_PROPOSAL_INTRO
          : undefined
      }
      busy={busy}
      complete={done !== null || batchProposed || run.proposed || run.unconfirmed}
      status={batchProposed ? LIQUIDITY_BATCH_PROPOSED : !reviewed ? 'Reading the pool and your positions…' : (tx.notice ?? tx.safeNonceGuidance)}
      error={batchError ?? tx.error}
      onClose={back}
      start={startRun}
      next={stopped ? { label: `Try again: step ${run.index + 1} of ${reviewed?.steps.length ?? 0}`, onClick: resume }
        : batchError && !run.running ? { label: 'Try again', onClick: startRun } : null}
    >
      {reviewed &&
      balances.data &&
      (reviewed.plan.tokenFunding > balances.data.tok || reviewed.plan.pairFunding > balances.data.pair) ? (
        <p className="text-sm text-orange-600">
          Heads up: your balance does not cover the 1% price headroom, so this edit reverts if
          the price moves against it. Lower the amount to be safe.
        </p>
      ) : null}
    </TxProgress>
  ) : null

  if (done) {
    return (
      <div className="mt-3 border-t border-smoke-200 pt-3">
        <p className="text-xs font-medium text-ink">
          Market {ids} on {chainName(chainId)} updated.
        </p>
        <button type="button" className="btn-secondary mt-3 min-h-[32px] px-3 text-xs" onClick={onClose}>
          Close
        </button>
        {dialog}
      </div>
    )
  }

  return (
    <div className="mt-3 border-t border-smoke-200 pt-3">
      <p className="text-xs font-medium text-ink">
        Edit market {ids} on {chainName(chainId)}
      </p>
      <p className="mt-1 text-xs text-smoke-500">
        {sym} sells as the price rises to the ceiling. {pairSym} buys as it falls to the floor.
        Each amount is used in full. Added amounts come from your wallet, and freed amounts and
        unclaimed fees return to it.
      </p>
      <LiquidityRangePreview
        floor={floor}
        ceiling={pool.issuance ?? null}
        current={pool.price}
        minimum={corridor?.floor ?? 0}
        maximum={corridor?.ceiling ?? 0}
        pairSymbol={pairSym}
        tokenSymbol={sym}
      />
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        <label className="text-xs text-smoke-500">
          {sym} to sell above the price
          <input
            className="input-well mt-1 min-h-[40px] w-full px-3 text-sm"
            type="number"
            min="0"
            placeholder="0"
            value={tokText}
            disabled={editing}
            onChange={event => setTokText(event.target.value)}
          />
          {inWallet(balances.data?.tok, 18, sym)}
        </label>
        <label className="text-xs text-smoke-500">
          {pairSym} to buy with below the price
          <input
            className="input-well mt-1 min-h-[40px] w-full px-3 text-sm"
            type="number"
            min="0"
            placeholder="0"
            value={pairText}
            disabled={editing}
            onChange={event => setPairText(event.target.value)}
          />
          {inWallet(balances.data?.pair, pairDec, pairSym)}
        </label>
      </div>
      {corridor ? (
        <label className="mt-2 flex items-start gap-2 text-xs text-smoke-700">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={refit}
            disabled={editing}
            onChange={event => setRefit(event.target.checked)}
          />
          <span>
            Match both sides to the current floor and ceiling ({formatPrice(corridor.floor)} to{' '}
            {formatPrice(corridor.ceiling)} {pairSym}/{sym}).
            {moved
              ? ' They have moved since you made this market.'
              : ' Not needed right now, they already match.'}
          </span>
        </label>
      ) : (
        <p className="mt-2 text-xs text-smoke-500">
          This project has no floor and ceiling to fit a market to, so the sides can only be
          topped up, freed or removed as they are.
        </p>
      )}
      {preview ? (
        <p className="mt-1.5 text-xs leading-relaxed text-smoke-700" role="status">
          {[sideLine(preview.token, 'token'), sideLine(preview.pair, 'pair')]
            .filter(Boolean)
            .map((line, index) => `${index === 0 ? sym : pairSym} side ${line}`)
            .join('. ')}
          .
        </p>
      ) : null}
      <p className="mt-1.5 text-xs leading-relaxed text-smoke-500">
        Set a side to 0 to remove that position. Both at 0 removes the market.
      </p>

      <div className="mt-3 flex flex-wrap justify-end gap-2">
        <button
          type="button"
          className="btn-secondary min-h-[44px] px-5 text-sm"
          disabled={busy}
          onClick={onClose}
        >
          Cancel
        </button>
        <button
          type="button"
          className="btn-primary min-h-[44px] px-5 text-sm"
          disabled={editing || isViewAs || !connectedAddress || !corridor}
          onClick={() => void handleReview()}
        >
          Edit the market
        </button>
      </div>
      <TxError
        error={reviewError}
        className="mt-2 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700"
      />
      {dialog}
    </div>
  )
}

/** The safety-check notice: each side's change in one line, then the wallet flows. */
function describeMarketEdit(pool: Pool, plan: MarketEditPlan, sym: string): string {
  const side = (edit: MarketSideEdit | null, own: 'token' | 'pair') => {
    if (!edit) return null
    const symbol = own === 'token' ? sym : pool.pair.symbol
    const decimals = own === 'token' ? 18 : pool.pair.decimals
    const id = edit.tokenId !== null ? ` position #${edit.tokenId.toString()}` : ' a new position'
    return `${symbol} side: ${SIDE_VERB[edit.kind]}${id}, holding about ${formatTokenAmount(edit.holding, decimals)} ${symbol} afterwards.`
  }
  const pulls = [
    plan.tokenFlow > 0n ? `${formatTokenAmount(plan.tokenFlow, 18)} ${sym}` : null,
    plan.pairFlow > 0n ? `${formatTokenAmount(plan.pairFlow, pool.pair.decimals)} ${pool.pair.symbol}` : null,
  ].filter(Boolean)
  return [
    side(plan.token, 'token'),
    side(plan.pair, 'pair'),
    pulls.length ? `Your wallet pays about ${pulls.join(' + ')}.` : null,
    'Unclaimed fees and anything freed return to your wallet in the same transaction. If the price moves too far before it lands, the whole edit reverts and every position stays as it is.',
  ]
    .filter(Boolean)
    .join(' ')
}
