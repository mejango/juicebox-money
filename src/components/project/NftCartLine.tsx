import { NftCheckoutImage } from '@/components/project/NftCheckoutImage'

/** Suggested tiers offer their quantity. Selected tiers also allow quantity adjustments. */
export function NftCartLine({ tierId, name, image, quantity, onRemove, onAdd, removeDisabled = false, addDisabled = false }: {
  tierId: number
  name: string
  image?: string | null
  quantity: number
  onRemove?: () => void
  onAdd: () => void
  removeDisabled?: boolean
  addDisabled?: boolean
}) {
  const stepButton = (label: string, symbol: string, click: () => void, disabled: boolean) => (
    <button type="button" onClick={click} disabled={disabled} aria-label={`${label} one ${name}`}
      className="flex h-6 w-6 items-center justify-center rounded-full border border-smoke-300 text-xs text-smoke-700 disabled:opacity-40">
      {symbol}
    </button>
  )
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span aria-hidden={onRemove ? undefined : true} className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded bg-white text-[10px] text-smoke-500">
        <NftCheckoutImage image={image} name={name} imageAlt="" className={onRemove ? "h-full w-full object-cover" : "h-full w-full object-contain"} fallback={`#${tierId}`} />
      </span>
      <span className="min-w-0 flex-1 truncate text-xs font-medium text-ink">{onRemove ? name : `${quantity} × ${name}`}</span>
      {onRemove ? <div className="flex shrink-0 items-center gap-1">
        {stepButton('Remove', '−', onRemove, removeDisabled)}
        <span className="min-w-4 text-center text-xs tabular-nums text-ink">{quantity}</span>
        {stepButton('Add', '+', onAdd, addDisabled)}
      </div> : (
        <button type="button" onClick={onAdd} aria-label={`Add ${name}`}
          className="shrink-0 rounded-full border border-smoke-300 px-3 py-1 text-xs font-medium text-ink">
          Add
        </button>
      )}
    </div>
  )
}
