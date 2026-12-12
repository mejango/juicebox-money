'use client'

import type { JBChainId } from '@bananapus/nana-sdk-core'
import { useMemo, useState } from 'react'
import { Skeleton } from '@/components/ui/Skeleton'
import { useProjectParticipants } from '@/hooks/useProjectParticipants'
import { useProjectTokenSymbol } from '@/hooks/useProjectTokenSymbol'
import { useLinkedDeployments } from '@/lib/sucker-group'
import { AddressText } from '@/components/ui/AddressLabel'
import { byChainOrder } from '@/lib/chainDisplay'
import { donutSlicePath } from '@/lib/donut'
import { compactTokenTotal, formatTokenAmount } from '@/lib/format'
import { replaceProjectTabHash } from '@/components/project/Tabs'

export type AggregatedHolder = {
  address: string
  balance: bigint
  volumeUsd: bigint
  chains: number[]
}

function holderPercent(balance: bigint, total: bigint): number {
  return total > 0n
    ? Number((balance * 1_000_000n) / total) / 10_000
    : 0
}

export function holderPercentLabel(balance: bigint, total: bigint): string {
  const pct = holderPercent(balance, total)
  if (pct >= 10) return `${pct.toFixed(2)}%`
  if (pct >= 1) return `${pct.toFixed(3)}%`
  if (pct >= 0.01) return `${pct.toFixed(4)}%`
  return '<0.01%'
}

/** One holder per address: an omnichain holder is one indexer row per chain, folded and ranked by balance. */
export function useAggregatedHolders(data: { items: { address: string; balance: string; volumeUsd?: string | null; chainId: number }[] } | undefined): AggregatedHolder[] {
  const items = data?.items
  // One row per holder: an omnichain holder shows up once per chain in the
  // indexer, so fold the rows together by address before ranking.
  return useMemo(() => {
    const byAddress = new Map<
      string,
      {
        address: string
        balance: bigint
        volumeUsd: bigint
        chains: Set<number>
      }
    >()
    for (const p of items ?? []) {
      const key = p.address.toLowerCase()
      const holder = byAddress.get(key) ?? {
        address: p.address,
        balance: 0n,
        volumeUsd: 0n,
        chains: new Set<number>(),
      }
      holder.balance += BigInt(p.balance)
      holder.volumeUsd += BigInt(p.volumeUsd || '0')
      holder.chains.add(p.chainId)
      byAddress.set(key, holder)
    }
    return [...byAddress.values()]
      .map(holder => ({
        ...holder,
        chains: [...holder.chains].sort(byChainOrder),
      }))
      .sort((a, b) => (b.balance > a.balance ? 1 : b.balance < a.balance ? -1 : 0))
  }, [items])
}

export function OwnersDonut({
  holders,
  total,
  countLabel,
  tokenUnit,
  isRevnet,
}: {
  holders: AggregatedHolder[]
  total: bigint
  countLabel: string
  tokenUnit: string
  /** Revnet holders are "owners"; every other project's are "holders". */
  isRevnet: boolean
}) {
  const [activeHolder, setActiveHolder] = useState<AggregatedHolder | null>(null)
  const drawable = holders.filter(holder => holder.balance > 0n).reverse()
  const slices: { holder: AggregatedHolder; path: string }[] = []
  let angle = 0

  if (drawable.length === 1) {
    slices.push({
      holder: drawable[0],
      path: donutSlicePath(0, Math.PI * 2 - 0.001),
    })
  } else {
    for (const holder of drawable) {
      const share = Number(
        (holder.balance * 1_000_000_000_000n) / total,
      ) / 1_000_000_000_000
      if (!Number.isFinite(share) || share <= 0) continue
      const next = angle + share * Math.PI * 2
      slices.push({ holder, path: donutSlicePath(angle, next) })
      angle = next
    }
  }

  return (
    <div className="relative min-w-0 text-center">
      <svg
        viewBox="0 0 240 218"
        role="img"
        aria-label={`${tokenUnit} owner distribution`}
        className="mx-auto block w-full max-w-[280px]"
      >
        {slices.map(({ holder, path }) => (
          <path
            key={holder.address}
            d={path}
            className="fill-crush-300 transition-colors hover:fill-crush-400"
            stroke="white"
            strokeWidth="0.8"
            tabIndex={0}
            aria-label={`${holder.address}, ${formatTokenAmount(holder.balance)} ${tokenUnit}, ${holderPercentLabel(holder.balance, total)}`}
            onPointerEnter={() => setActiveHolder(holder)}
            onPointerLeave={() => setActiveHolder(null)}
            onFocus={() => setActiveHolder(holder)}
            onBlur={() => setActiveHolder(null)}
          >
            <title>
              {holder.address} — {holderPercentLabel(holder.balance, total)}
            </title>
          </path>
        ))}
        <text
          x="120"
          y="108"
          textAnchor="middle"
          className="fill-ink font-agrandir text-[28px] font-medium"
        >
          {countLabel}
        </text>
        <text
          x="120"
          y="132"
          textAnchor="middle"
          className="fill-smoke-500 text-[11px] uppercase tracking-wide"
        >
          {isRevnet ? 'owners' : 'holders'}
        </text>
      </svg>
      {activeHolder ? (
        <div
          role="tooltip"
          className="pointer-events-none absolute left-1/2 top-2 z-10 min-w-[180px] -translate-x-1/2 rounded-lg bg-ink px-3 py-2 text-left text-xs text-white shadow-lg"
        >
          <p className="font-medium">
            <AddressText address={activeHolder.address} />
          </p>
          <p className="mt-0.5 whitespace-nowrap text-white/80">
            {formatTokenAmount(activeHolder.balance)} {tokenUnit} |{' '}
            {holderPercentLabel(activeHolder.balance, total)}
          </p>
        </div>
      ) : null}
      <p className="mt-1 text-xs text-smoke-500">
        Total: {compactTokenTotal(total)} {tokenUnit}
      </p>
    </div>
  )
}

/** The holder donut on its own, for the Overview tab. The Tokens tab pairs it with the holder table. */
export function HolderDistributionCard({
  chainId,
  projectId,
  suckerGroupId,
  chains: listed,
  isRevnet,
}: {
  chainId: JBChainId
  projectId: number
  suckerGroupId: string | null
  chains: [number, number][]
  isRevnet: boolean
}) {
  // Same per-deployment read as the Tokens tab, so the two always agree. Until the registry check
  // lands it reads the listed chains, the header's own read, so the two share one request.
  const { deployments: chains, pending } = useLinkedDeployments([chainId, projectId], listed)
  const linked = pending ? listed : chains
  const refs = linked.length ? linked : [[chainId, projectId] as [number, number]]
  const { data, isLoading, isError } = useProjectParticipants(refs, suckerGroupId, true)
  const holders = useAggregatedHolders(data)
  const { data: projectToken } = useProjectTokenSymbol(chainId, projectId)
  if (isError || (!isLoading && !holders.length)) return null
  const total = holders.reduce((sum, holder) => sum + holder.balance, 0n)
  const exact = !!data && data.totalCount <= data.items.length
  return (
    <div className="card p-5">
      <div className="flex items-center justify-between gap-3">
        <span className="field-label">Holders</span>
        <button
          type="button"
          onClick={() => replaceProjectTabHash(isRevnet ? '#owners' : '#tokens')}
          className="text-xs font-medium text-bluebs-600 hover:underline"
        >
          View token info
        </button>
      </div>
      {isLoading ? (
        <Skeleton className="mx-auto mt-4 aspect-square w-full max-w-[220px] rounded-full" />
      ) : (
        <div className="mt-4">
          <OwnersDonut
            holders={holders}
            total={total}
            countLabel={exact ? String(holders.length) : `${holders.length}+`}
            tokenUnit={projectToken?.symbol || 'tokens'}
            isRevnet={isRevnet}
          />
        </div>
      )}
    </div>
  )
}
