'use client'

import { NftCheckoutImage } from '@/components/project/NftCheckoutImage'
import { QuantityStepper } from '@/components/ui/QuantityStepper'

const priceClassName = 'inline-block w-full px-2 pb-2 text-[11px] text-smoke-700'

/** Presentation only: the protocol owner supplies quantities, prices and actions. Without onAdd and
 *  onRemove a selected card shows its price, for a checkout whose cart line holds the stepper. */
export function NftCheckoutCard({ tierId, name, image, qty, priceLabel, soldOut, busy, canAdd, rank, note, onSelect, onAdd, onRemove }: {
  tierId: number
  name: string
  image?: string | null
  qty: number
  priceLabel: string
  soldOut: boolean
  busy: boolean
  canAdd: boolean
  rank?: number
  /** A quiet line under the price, set apart by a short faint rule. */
  note?: string
  onSelect: () => void
  onAdd?: () => void
  onRemove?: () => void
}) {
  return (
                <div
                  data-nft-checkout-tier={tierId}
                  className={`relative w-24 shrink-0 overflow-hidden rounded-lg border bg-white text-center transition ${
                    qty > 0
                      ? "border-bluebs-500 bg-bluebs-25"
                      : "border-smoke-200 hover:border-bluebs-300"
                  } ${soldOut ? "opacity-40" : ""}`}
                >
                  {rank != null ? (
                    <span className="pointer-events-none absolute left-1.5 top-1.5 z-10 rounded-full bg-white/90 px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-ink shadow-sm">
                      #{rank}
                    </span>
                  ) : null}
                  {qty > 0 ? (
                    <span className="absolute right-1.5 top-1.5 z-10 flex h-5 min-w-5 items-center justify-center rounded-full bg-bluebs-600 px-1 text-[10px] font-medium text-white">
                      {qty}
                    </span>
                  ) : null}
                  <button
                    type="button"
                    aria-label={name}
                    onClick={() => {
                      if (soldOut || qty > 0) return;
                      onSelect();
                    }}
                    disabled={busy || soldOut || (qty === 0 && !canAdd)}
                    className="block w-full disabled:cursor-not-allowed"
                    title={
                      soldOut
                        ? `${name} is sold out`
                        : `Add ${name} to cart`
                    }
                  >
                    <NftCheckoutImage image={image} name={name} loading="lazy" className="block aspect-square w-full object-contain" fallback={
                      <span className="flex aspect-square w-full flex-col items-center justify-center gap-1 bg-smoke-75 px-2 text-xs text-smoke-500"><span>#{tierId}</span><span className="line-clamp-3 break-words">{name}</span></span>
                    } />
                  </button>
                  {soldOut ? (
                    <p className="px-2 pb-2 text-[10px] text-smoke-500">
                      Sold out
                    </p>
                  ) : qty === 0 ? (
                    <button
                      type="button"
                      onClick={onSelect}
                      disabled={busy || !canAdd}
                      className={priceClassName}
                    >
                      {priceLabel}
                    </button>
                  ) : !onAdd || !onRemove ? (
                    <p className={priceClassName}>{priceLabel}</p>
                  ) : (
                    <QuantityStepper
                      size="sm"
                      quantity={qty}
                      itemName={name}
                      onRemove={onRemove}
                      onAdd={onAdd}
                      disabledRemove={busy || qty === 0}
                      disabledAdd={busy || !canAdd}
                    />
                  )}
                  {note ? (
                    <>
                      <hr aria-hidden className="mx-auto w-1/3 border-smoke-100" />
                      <p className="truncate px-2 pb-2 pt-1.5 text-[11px] tabular-nums text-smoke-600">{note}</p>
                    </>
                  ) : null}
                </div>
  )
}
