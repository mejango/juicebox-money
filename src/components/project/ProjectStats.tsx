'use client'

import { useProjectParticipants } from '@/hooks/useProjectParticipants'
import { useKeptQuery } from '@/hooks/useKeptQuery'

import type { JBChainId } from '@bananapus/nana-sdk-core'
import { useQueryClient } from '@tanstack/react-query'
import { combineTreasuries, readChainTreasury, treasuryTotal, TREASURY_FRESHNESS_MS, type TreasurySnapshot } from '@/lib/project-treasury'
import {
  Suspense,
  use,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { type PublicClient } from 'viem'
import { useConfig } from 'wagmi'
import { getPublicClient } from 'wagmi/actions'
import { ChainIcon } from '@/components/ChainIcon'
import { Skeleton } from '@/components/ui/Skeleton'
import {
  formatTokenAmount,
  formatUsd18,
} from '@/lib/format'
import { chainName } from '@/lib/urn'
import { accountingContextsQuery, projectDisplayQuery } from '@/lib/project-display-queries'
import { distinctTokenHolders, PROJECT_TOTAL_LABEL } from '@/lib/project-stats'
import { Revalidating } from '@/components/ui/Revalidating'

export function Stat({
  label,
  value,
  className = '',
  pending = false,
}: {
  label: string
  value: ReactNode
  className?: string
  /** Restored from the last session and still confirming. */
  pending?: boolean
}) {
  return (
    <div data-project-stat className={`text-base sm:text-lg ${className}`}>
      <div>
        <span className="font-agrandir font-medium text-ink">
          <Revalidating pending={pending}>{value}</Revalidating>
        </span>{" "}
        <span className="text-smoke-600">{label}</span>
      </div>
    </div>
  )
}

export function HoverBreakdownStat({
  label,
  value,
  tooltipId,
  align = 'right',
  className = '',
  children,
  pending = false,
}: {
  label: string
  value: ReactNode
  tooltipId: string
  align?: 'left' | 'right'
  className?: string
  children: ReactNode
  /** Restored from the last session and still confirming. */
  pending?: boolean
}) {
  const cardRef = useRef<HTMLDivElement>(null)
  const [isMobile, setIsMobile] = useState(false)
  const [mobileOpen, setMobileOpen] = useState(false)

  useEffect(() => {
    const query = window.matchMedia('(max-width: 639px)')
    const update = () => {
      setIsMobile(query.matches)
      if (!query.matches) setMobileOpen(false)
    }
    update()
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])

  useEffect(() => {
    if (!isMobile || !mobileOpen) return
    const closeOutside = (event: PointerEvent) => {
      if (!cardRef.current?.contains(event.target as Node)) {
        setMobileOpen(false)
      }
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMobileOpen(false)
    }
    document.addEventListener('pointerdown', closeOutside, true)
    document.addEventListener('keydown', closeOnEscape, true)
    return () => {
      document.removeEventListener('pointerdown', closeOutside, true)
      document.removeEventListener('keydown', closeOnEscape, true)
    }
  }, [isMobile, mobileOpen])

  return (
    <div
      ref={cardRef}
      data-project-stat
      className={`group relative text-base sm:text-lg ${className}`}
    >
      <div>
        <button
          type="button"
          className="cursor-help font-agrandir font-medium text-ink underline decoration-smoke-300 decoration-dotted underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-bluebs-500"
          aria-describedby={tooltipId}
          aria-expanded={isMobile ? mobileOpen : undefined}
          onClick={() => {
            if (isMobile) setMobileOpen(open => !open)
          }}
        >
          <Revalidating pending={pending}>{value}</Revalidating>
        </button>
        <span className="text-smoke-600"> {label}</span>
        <div
          id={tooltipId}
          role="tooltip"
          aria-hidden={isMobile ? !mobileOpen : undefined}
          className={`invisible absolute top-[calc(100%+0.5rem)] z-40 max-h-[min(24rem,60vh)] w-[min(22rem,calc(100vw-2rem))] overflow-y-auto rounded-lg border border-smoke-200 bg-white p-3 opacity-0 shadow-lg sm:group-hover:visible sm:group-hover:opacity-100 sm:group-focus-within:visible sm:group-focus-within:opacity-100 ${
            mobileOpen ? 'visible opacity-100' : ''
          } ${
            align === 'left' ? 'left-3' : 'right-3'
          }`}
        >
          {children}
        </div>
      </div>
    </div>
  )
}

export function ProjectBalanceLoading() {
  return <Stat label="balance" className="border-l border-smoke-200 pl-4" value={
    <Skeleton as="span" role="status" aria-label="Loading project balance" className="inline-block h-7 w-24 rounded align-middle" />
  } />
}

export function ProjectBalance({ chains, initial, incompleteGroup }: {
  chains: [number, number][]
  initial: TreasurySnapshot
  incompleteGroup: boolean
}) {
  const config = useConfig()
  const queryClient = useQueryClient()
  const treasuryTooltipId = useId()
  const query = useKeptQuery(projectDisplayQuery(queryClient, {
    staleTime: TREASURY_FRESHNESS_MS,
    initialData: { value: initial.value, expiresAt: initial.value.failedChainIds.length ? 0 : initial.updatedAt + TREASURY_FRESHNESS_MS },
    initialDataUpdatedAt: initial.updatedAt,
    // A later server read (including a failed peer) must supersede this browser's old snapshot.
    queryKey: ['projectTreasuryUsd', chains, initial.updatedAt, initial.value.failedChainIds],
    retry: 1,
    // A chain that couldn't be read is read again until the total is known.
    refetchInterval: (query: { state: { data?: { value: { failedChainIds: number[] } } } }) =>
      query.state.data?.value.failedChainIds.length ? 20_000 : false,
    queryFn: async (reader) => {
      const chainResults = await Promise.all(
        chains.map(pair => readChainTreasury(
          getPublicClient(config, { chainId: pair[0] as JBChainId }) as PublicClient | undefined,
          pair,
          (client, project) => reader.fetchQuery(accountingContextsQuery(client, project)),
        )),
      )
      return combineTreasuries(chainResults)
    },
  }))

  const data = query.data ?? initial.value
  const treasury = chains.length > 0 && !incompleteGroup ? treasuryTotal(data.rows, data.failedChainIds) : null
  const hasBreakdown = data.rows.length > 0 || data.failedChainIds.length > 0 || incompleteGroup
  const treasuryValue = !treasury ? '—' : treasury.unpriced.length
    ? (treasury.usd > 0n ? `${formatUsd18(treasury.usd)} priced` : '—')
    : formatUsd18(treasury.usd)

  return hasBreakdown ? (
    <HoverBreakdownStat
      label="balance"
      value={treasuryValue}
      tooltipId={treasuryTooltipId}
      className="border-l border-smoke-200 pl-4"
      pending={query.isFetching && !!query.data}
    >
      <p className="mb-2 text-xs font-medium uppercase tracking-wide text-smoke-500">
        Balance breakdown
      </p>
      <div className="space-y-2">
        {data.rows.filter(row => row.balance !== 0n).map((row, index) => (
          <div
            key={`${row.chainId}-${row.symbol}-${index}`}
            className="flex items-start justify-between gap-4 text-xs"
          >
            <span className="inline-flex min-w-0 items-center gap-1.5 text-smoke-600">
              <ChainIcon chainId={row.chainId} size={17} />
              <span className="truncate">{chainName(row.chainId)}</span>
            </span>
            <span className="shrink-0 text-right tabular-nums text-ink">
              <span className="block">
                {formatTokenAmount(row.balance, row.decimals)} {row.symbol}
              </span>
              <span className="block text-[11px] text-smoke-500">
                {row.priceUnavailable ? 'USD price unavailable' : row.usd == null
                  ? 'No USD price'
                  : formatUsd18(row.usd)}
              </span>
            </span>
          </div>
        ))}
        {data.failedChainIds.map(chainId => (
          <div
            key={`failed-${chainId}`}
            className="flex items-center justify-between gap-4 text-xs text-smoke-500"
          >
            <span className="inline-flex items-center gap-1.5">
              <ChainIcon chainId={chainId} size={17} />
              {chainName(chainId)}
            </span>
            <span>Unavailable</span>
          </div>
        ))}
      </div>
      <div className="mt-2 flex items-center justify-between gap-4 border-t border-smoke-200 pt-2 text-xs font-medium text-ink">
        <span>All chains</span>
        <span className="tabular-nums">{treasuryValue}</span>
      </div>
      {incompleteGroup ? <p className="mt-1 text-xs text-smoke-500">Other deployments could not be verified.</p> : null}
      {treasury?.unpriced.length ? (
        <p className="mt-1 text-[11px] text-smoke-500">
          Excludes {treasury.unpriced.join(', ')}: no USD price
        </p>
      ) : null}
    </HoverBreakdownStat>
  ) : (
    <Stat
      label="balance"
      value={treasuryValue}
      className="border-l border-smoke-200 pl-4"
      pending={query.isFetching && !!query.data}
    />
  )
}

export function ProjectStats({
  totalRaisedUsd,
  raisedByChain,
  paymentsCount,
  suckerGroupId,
  chains,
  isRevnet,
  balance,
  serverHolders,
}: {
  /** Bendystraw's indexed, 18-decimal fixed-point USD volume. */
  totalRaisedUsd: string | null
  /**
   * Bendystraw's indexed volume for each deployment: USD, plus the raw amount
   * in the deployment's accounting token when the indexer knows that token.
   */
  raisedByChain: {
    chainId: number
    usd: string
    /** The raw amount paid in each token, like the balance breakdown. */
    tokens: { volume: string; symbol: string; decimals: number }[]
  }[]
  paymentsCount: number
  suckerGroupId: string | null
  /** [chainId, projectId] pairs across the sucker group. */
  chains: [number, number][]
  isRevnet: boolean
  balance: ReactNode
  /** The server's holder count, shown until the live read lands. */
  serverHolders?: Promise<HolderCount | null>
}) {
  const raisedTooltipId = useId()
  const {
    data: participantData,
    isLoading: holdersLoading,
    isError: holdersError,
    isFetching: holdersFetching,
  } = useProjectParticipants(chains, suckerGroupId, chains.length > 0)

  const raisedValue = totalRaisedUsd ? formatUsd18(totalRaisedUsd) : '—'
  const holders = useMemo(
    () => participantData ? distinctTokenHolders(participantData, chains.length === 1) : null,
    [participantData, chains.length],
  )
  const holderValue = holdersLoading
    ? <Skeleton as="span" className="inline-block h-7 w-20 rounded align-middle" />
    : holdersError || !holders
      ? '—'
      : `${holders.count.toLocaleString('en-US')}${holders.exact ? '' : '+'}`


  return (
    <div
      data-project-stats
      className="mt-2 space-y-1 md:flex md:items-center md:gap-x-4 md:space-y-0"
    >
      <div className="flex items-center gap-x-4 md:contents">
        <HoverBreakdownStat
          label={PROJECT_TOTAL_LABEL}
          value={raisedValue}
          tooltipId={raisedTooltipId}
          align="left"
        >
          <p className="mb-2 text-xs font-medium uppercase tracking-wide text-smoke-500">
            Total by chain
          </p>
          <div className="space-y-2">
            {raisedByChain.filter(row => BigInt(row.usd) !== 0n || row.tokens.some(token => BigInt(token.volume) !== 0n)).map(row => (
              <div
                key={row.chainId}
                className="flex items-start justify-between gap-4 text-xs"
              >
                <span className="inline-flex min-w-0 items-center gap-1.5 text-smoke-600">
                  <ChainIcon chainId={row.chainId} size={17} />
                  <span className="truncate">{chainName(row.chainId)}</span>
                </span>
                <span className="shrink-0 text-right tabular-nums text-ink">
                  {row.tokens.map(token => (
                    <span key={token.symbol} className="block">
                      {formatTokenAmount(token.volume, token.decimals)} {token.symbol}
                    </span>
                  ))}
                  <span className={row.tokens.length ? 'block text-[11px] text-smoke-500' : 'block'}>
                    {formatUsd18(row.usd)}
                  </span>
                </span>
              </div>
            ))}
          </div>
          <div className="mt-2 flex items-center justify-between gap-4 border-t border-smoke-200 pt-2 text-xs font-medium text-ink">
            <span>All chains</span>
            <span className="tabular-nums">{raisedValue}</span>
          </div>
        </HoverBreakdownStat>

        {balance}
      </div>

      <div className="flex items-center gap-x-4 md:contents">
        <Stat
          label={paymentsCount === 1 ? "payment" : "payments"}
          value={paymentsCount.toLocaleString('en-US')}
          className="md:border-l md:border-smoke-200 md:pl-4"
        />
        {holdersLoading && serverHolders ? (
          <Suspense fallback={<HolderStat isRevnet={isRevnet} holders={null} value={holderValue} />}>
            <ServerHolderStat isRevnet={isRevnet} holders={serverHolders} fallback={holderValue} />
          </Suspense>
        ) : (
          <HolderStat
            isRevnet={isRevnet}
            holders={holders}
            value={holderValue}
            pending={holdersFetching && !!participantData}
          />
        )}
      </div>
    </div>
  )
}

type HolderCount = { count: number; exact: boolean }

function HolderStat({ isRevnet, holders, value, pending }: { isRevnet: boolean; holders: HolderCount | null; value: ReactNode; pending?: boolean }) {
  const one = holders?.exact && holders.count === 1
  return (
    <Stat
      label={isRevnet ? (one ? 'owner' : 'owners') : one ? 'holder' : 'holders'}
      value={value}
      className="border-l border-smoke-200 pl-4"
      pending={pending}
    />
  )
}

function ServerHolderStat({ isRevnet, holders: pending, fallback }: { isRevnet: boolean; holders: Promise<HolderCount | null>; fallback: ReactNode }) {
  const holders = use(pending)
  return (
    <HolderStat
      isRevnet={isRevnet}
      holders={holders}
      value={holders ? `${holders.count.toLocaleString('en-US')}${holders.exact ? '' : '+'}` : fallback}
    />
  )
}
