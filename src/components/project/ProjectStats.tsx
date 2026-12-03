'use client'

import { useKeptQuery } from '@/hooks/useKeptQuery'

import {
  JBCoreContracts,
  USD_CURRENCY_ID,
  jbV6ContractAddress,
  jbPricesAbi,
  jbTerminalStoreAbi,
  type JBChainId,
} from '@bananapus/nana-sdk-core'
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { type Address, type PublicClient } from 'viem'
import { useConfig } from 'wagmi'
import { getPublicClient } from 'wagmi/actions'
import { ChainIcon } from '@/components/ChainIcon'
import { Skeleton } from '@/components/ui/Skeleton'
import type { BsParticipant } from '@/lib/bendystraw'
import {
  formatTokenAmount,
  formatUsd18,
  treasuryUsdValue,
} from '@/lib/format'
import { contractReverted } from '@/lib/errors'
import { isCanonicalUsdc, tokenSymbol } from '@/lib/token-symbol'
import { chainName } from '@/lib/urn'
import { PERSIST } from '@/lib/query-persist'
import { accountingContextsQuery, projectDisplayQuery } from '@/lib/project-display-queries'
import { Revalidating } from '@/components/ui/Revalidating'

type TreasuryRow = {
  chainId: number
  symbol: string
  decimals: number
  balance: bigint
  /** 18-decimal fixed-point USD. Null means no trustworthy USD feed. */
  usd: bigint | null
}

type ChainTreasury = {
  chainId: number
  verified: boolean
  rows: TreasuryRow[]
}

/**
 * The priced tokens' USD total, and the symbols of held tokens with no USD price, which it
 * leaves out. Null while any chain is unread: its holdings are unknown, not unpriced.
 */
export function treasuryTotal(
  rows: ReadonlyArray<Pick<TreasuryRow, 'symbol' | 'balance' | 'usd'>>,
  failedChainIds: readonly number[],
): { usd: bigint; unpriced: string[] } | null {
  if (failedChainIds.length > 0) return null
  return {
    usd: rows.reduce((sum, row) => sum + (row.usd ?? 0n), 0n),
    unpriced: [
      ...new Set(
        rows.filter(row => row.balance !== 0n && row.usd == null).map(row => row.symbol),
      ),
    ],
  }
}

/**
 * The USD price of one whole accounting-token unit, at 18 decimals: JBPrices checks the project's
 * feeds first, then protocol defaults. Null when the chain answers that no feed exists. A read
 * that fails throws, since the token may well have a price: its chain is unread, not unpriced.
 */
export async function readTreasuryUsdPrice(
  client: PublicClient,
  prices: Address,
  projectId: bigint,
  currency: number,
): Promise<bigint | null> {
  try {
    return await client.readContract({
      address: prices,
      abi: jbPricesAbi,
      functionName: 'pricePerUnitOf',
      args: [projectId, BigInt(USD_CURRENCY_ID(6)), BigInt(currency), 18n],
    })
  } catch (error) {
    if (contractReverted(error)) return null
    throw error
  }
}

type ParticipantPage = {
  items: BsParticipant[]
  totalCount: number
}

async function fetchParticipants(query: string): Promise<ParticipantPage> {
  const response = await fetch(`/api/participants?${query}`)
  if (!response.ok) throw new Error('Holder data unavailable')
  return (await response.json()) as ParticipantPage
}

async function readChainTreasury(
  config: ReturnType<typeof useConfig>,
  [rawChainId, rawProjectId]: [number, number],
  queryClient: Pick<QueryClient, 'fetchQuery'>,
): Promise<ChainTreasury> {
  const chainId = rawChainId as JBChainId
  const client = getPublicClient(config, { chainId }) as
    | PublicClient
    | undefined
  const terminal = jbV6ContractAddress[JBCoreContracts.JBMultiTerminal][
    chainId
  ] as Address | undefined
  const store = jbV6ContractAddress[JBCoreContracts.JBTerminalStore][
    chainId
  ] as Address | undefined
  const prices = jbV6ContractAddress[JBCoreContracts.JBPrices][chainId] as
    | Address
    | undefined

  if (!client || !terminal || !store || !prices) {
    return { chainId, verified: false, rows: [] }
  }

  try {
    const projectId = BigInt(rawProjectId)
    const contexts = await queryClient.fetchQuery(accountingContextsQuery(client, { chainId, projectId }))
    const rows = await Promise.all(
      contexts.map(async (context): Promise<TreasuryRow> => {
        const [balance, symbol] = await Promise.all([
          client.readContract({
            address: store,
            abi: jbTerminalStoreAbi,
            functionName: 'balanceOf',
            args: [terminal, projectId, context.token],
          }),
          tokenSymbol(client, context.token, { chainId }),
        ])

        const usdPrice =
          balance === 0n ? 0n : await readTreasuryUsdPrice(client, prices, projectId, context.currency)
        const usd = treasuryUsdValue({
          balance,
          usdPrice,
          canonicalUsdc: isCanonicalUsdc(context.token, chainId),
          decimals: context.decimals,
        })

        return {
          chainId,
          symbol,
          decimals: context.decimals,
          balance,
          usd,
        }
      }),
    )

    return { chainId, verified: true, rows }
  } catch {
    return { chainId, verified: false, rows: [] }
  }
}

function Stat({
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

export function ProjectStats({
  totalRaisedUsd,
  raisedByChain,
  paymentsCount,
  suckerGroupId,
  chains,
  isRevnet,
}: {
  /** Bendystraw's indexed, 18-decimal fixed-point USD volume. */
  totalRaisedUsd: string
  /**
   * Bendystraw's indexed volume for each deployment: USD, plus the raw amount
   * in the deployment's accounting token when the indexer knows that token.
   */
  raisedByChain: {
    chainId: number
    usd: string
    volume?: string
    symbol?: string | null
    decimals?: number | null
  }[]
  paymentsCount: number
  suckerGroupId: string | null
  /** [chainId, projectId] pairs across the sucker group. */
  chains: [number, number][]
  isRevnet: boolean
}) {
  const config = useConfig()
  const queryClient = useQueryClient()
  const raisedTooltipId = useId()
  const treasuryTooltipId = useId()
  const { data, isLoading, isFetching: treasuryFetching } = useKeptQuery(projectDisplayQuery(queryClient, {
    staleTime: 30000,
    queryKey: ['projectTreasuryUsd', chains],
    meta: PERSIST,
    retry: 1,
    // A chain that couldn't be read is read again until the total is known.
    refetchInterval: (query: { state: { data?: { value: { failedChainIds: number[] } } } }) =>
      query.state.data?.value.failedChainIds.length ? 20_000 : false,
    queryFn: async (reader) => {
      const chainResults = await Promise.all(
        chains.map(pair => readChainTreasury(config, pair, reader)),
      )
      const rows = chainResults.flatMap(result => result.rows)
      const failedChainIds = chainResults
        .filter(result => !result.verified)
        .map(result => result.chainId)
      return { rows, failedChainIds }
    },
  }))

  const {
    data: participantData,
    isLoading: holdersLoading,
    isError: holdersError,
    isFetching: holdersFetching,
  } = useQuery({
    queryKey: [
      'participants',
      suckerGroupId ??
        chains
          .map(([chainId, projectId]) => `${chainId}:${projectId}`)
          .join(','),
    ],
    enabled: chains.length > 0,
    staleTime: 60_000,
    retry: 1,
    queryFn: async () => {
      // A sucker-group query returns every deployment in one response. Fall
      // back to the verified chain/project pairs if that aggregate is not yet
      // available, as can happen while the indexer catches up to a new group.
      if (suckerGroupId) {
        try {
          // The chainId rides along as an endpoint-routing hint (testnet
          // groups live on the testnet indexer).
          const grouped = await fetchParticipants(
            `suckerGroupId=${encodeURIComponent(suckerGroupId)}&chainId=${chains[0]?.[0] ?? ''}`,
          )
          if (grouped.items.length > 0) return grouped
        } catch {
          // The per-deployment reads below are the authoritative fallback.
        }
      }

      const pages = await Promise.all(
        chains.map(([chainId, projectId]) =>
          fetchParticipants(`chainId=${chainId}&projectId=${projectId}`),
        ),
      )
      return {
        items: pages.flatMap(page => page.items),
        totalCount: pages.reduce((sum, page) => sum + page.totalCount, 0),
      }
    },
  })

  // Bendystraw emits one participant row per deployment. Count each address
  // once so an omnichain token holder is still one holder in this card.
  const holderCount = useMemo(() => {
    const addresses = new Set<string>()
    for (const participant of participantData?.items ?? []) {
      try {
        if (BigInt(participant.balance) > 0n) {
          addresses.add(participant.address.toLowerCase())
        }
      } catch {
        // Ignore malformed indexer rows rather than calling them holders.
      }
    }
    return addresses.size
  }, [participantData])
  const holderCountIsExact =
    !!participantData &&
    participantData.totalCount <= participantData.items.length
  const holderValue = holdersLoading
    ? <Skeleton as="span" className="inline-block h-7 w-20 rounded align-middle" />
    : holdersError || !participantData
      ? '—'
      : `${holderCount.toLocaleString('en-US')}${holderCountIsExact ? '' : '+'}`

  // From the rows at render, so a persisted answer from an older build still reads.
  const treasury = data ? treasuryTotal(data.rows, data.failedChainIds) : null
  const hasBreakdown =
    !!data && (data.rows.length > 0 || data.failedChainIds.length > 0)
  const treasuryValue = isLoading
    ? <Skeleton as="span" className="inline-block h-7 w-24 rounded align-middle" />
    : treasury
      ? formatUsd18(treasury.usd)
      : '—'

  return (
    <div
      data-project-stats
      className="mt-2 space-y-1 md:flex md:items-center md:gap-x-4 md:space-y-0"
    >
      <div className="flex items-center gap-x-4 md:contents">
        <HoverBreakdownStat
          label="raised"
          value={formatUsd18(totalRaisedUsd)}
          tooltipId={raisedTooltipId}
          align="left"
        >
          <p className="mb-2 text-xs font-medium uppercase tracking-wide text-smoke-500">
            Raised by chain
          </p>
          <div className="space-y-2">
            {raisedByChain.filter(row => BigInt(row.usd) !== 0n || BigInt(row.volume ?? 0) !== 0n).map(row => (
              <div
                key={row.chainId}
                className="flex items-start justify-between gap-4 text-xs"
              >
                <span className="inline-flex min-w-0 items-center gap-1.5 text-smoke-600">
                  <ChainIcon chainId={row.chainId} size={17} />
                  <span className="truncate">{chainName(row.chainId)}</span>
                </span>
                {row.volume != null && row.symbol && row.decimals != null ? (
                  <span className="shrink-0 text-right tabular-nums text-ink">
                    <span className="block">
                      {formatTokenAmount(row.volume, row.decimals)} {row.symbol}
                    </span>
                    <span className="block text-[11px] text-smoke-500">
                      {formatUsd18(row.usd)}
                    </span>
                  </span>
                ) : (
                  <span className="shrink-0 tabular-nums text-ink">
                    {formatUsd18(row.usd)}
                  </span>
                )}
              </div>
            ))}
          </div>
          <div className="mt-2 flex items-center justify-between gap-4 border-t border-smoke-200 pt-2 text-xs font-medium text-ink">
            <span>All chains</span>
            <span className="tabular-nums">{formatUsd18(totalRaisedUsd)}</span>
          </div>
        </HoverBreakdownStat>

        {hasBreakdown ? (
          <HoverBreakdownStat
            label="balance"
            value={treasuryValue}
            tooltipId={treasuryTooltipId}
            className="border-l border-smoke-200 pl-4"
            pending={treasuryFetching && !!data}
          >
            <p className="mb-2 text-xs font-medium uppercase tracking-wide text-smoke-500">
              Balance breakdown
            </p>
            <div className="space-y-2">
              {data?.rows.filter(row => row.balance !== 0n).map((row, index) => (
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
                      {row.usd == null
                        ? 'No USD price'
                        : formatUsd18(row.usd)}
                    </span>
                  </span>
                </div>
              ))}
              {data?.failedChainIds.map(chainId => (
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
            pending={treasuryFetching && !!data}
          />
        )}
      </div>

      <div className="flex items-center gap-x-4 md:contents">
        <Stat
          label={paymentsCount === 1 ? "payment" : "payments"}
          value={paymentsCount.toLocaleString('en-US')}
          className="md:border-l md:border-smoke-200 md:pl-4"
        />
        <Stat
          label={
            isRevnet
              ? holderCountIsExact && holderCount === 1
                ? "owner"
                : "owners"
              : holderCountIsExact && holderCount === 1
                ? "holder"
                : "holders"
          }
          value={holderValue}
          className="border-l border-smoke-200 pl-4"
          pending={holdersFetching && !!participantData}
        />
      </div>
    </div>
  )
}
