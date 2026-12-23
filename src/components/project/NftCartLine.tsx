import { useOpenShopItemHere } from '@/components/project/Tabs'
import { NftCheckoutImage } from '@/components/project/NftCheckoutImage'
import { QuantityStepper } from '@/components/ui/QuantityStepper'

/** Suggested tiers offer their quantity. Selected tiers also allow quantity adjustments. */
export function NftCartLine({ tierId, name, image, href, quantity, price, onRemove, onAdd, removeDisabled = false, addDisabled = false }: {
  tierId: number
  name: string
  image?: string | null
  /** The item's page link: its picture and name open the item. */
  href?: string
  quantity: number
  /** One item's price, shown under the name. Absent when the item has no live tier to price it. */
  price?: string
  onRemove?: () => void
  onAdd: () => void
  removeDisabled?: boolean
  addDisabled?: boolean
}) {
  const openHere = useOpenShopItemHere()
  const title = onRemove ? name : `${quantity} × ${name}`
  const thumb = (
    <span aria-hidden={onRemove && !href ? undefined : true} className="flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-smoke-200 bg-white text-[10px] text-smoke-500 sm:size-16">
      <NftCheckoutImage image={image} name={name} imageAlt="" className="h-full w-full object-contain" fallback={`#${tierId}`} />
    </span>
  )
  return (
    <div className="flex min-w-0 items-center gap-2">
      {href ? <a href={href} onClick={openHere} aria-label={`View ${name}`} className="shrink-0">{thumb}</a> : thumb}
      <span className="min-w-0 flex-1 text-xs">
        {href ? <a href={href} onClick={openHere} className="block truncate font-medium text-ink hover:underline">{title}</a>
          : <span className="block truncate font-medium text-ink">{title}</span>}
        {price ? <span className="block truncate text-[11px] text-smoke-500">{price}{quantity > 1 ? ' each' : ''}</span> : null}
      </span>
      {onRemove ? (
        <QuantityStepper size="cart" quantity={quantity} itemName={name} onRemove={onRemove} onAdd={onAdd}
          disabledRemove={removeDisabled} disabledAdd={addDisabled} />
      ) : (
        <button type="button" onClick={onAdd} aria-label={`Add ${name}`}
          className="shrink-0 rounded-full border border-smoke-300 px-3 py-1 text-xs font-medium text-ink">
          Add
        </button>
      )}
    </div>
  )
}
