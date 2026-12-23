import { useOpenShopItemHere } from '@/components/project/Tabs'
import { NftCheckoutImage } from '@/components/project/NftCheckoutImage'

export type PurchasedItem = {
  tierId: number; name: string; image?: string | null; quantity: number; href?: string
  /** The item is in the shop of the page it is shown on, so it can open over that page. */
  here?: boolean
}

export function PurchasedItemArtwork({ items, compact = false }: { items: readonly PurchasedItem[]; compact?: boolean }) {
  const multiple = items.length > 1
  const openHere = useOpenShopItemHere()
  return (
    <ul aria-label="Items received" tabIndex={multiple ? 0 : undefined}
      className={compact ? 'mt-2 flex max-w-full gap-2 overflow-x-auto overscroll-x-contain p-1' : multiple ? 'mt-5 flex justify-center-safe gap-4 overflow-x-auto overscroll-x-contain p-1 pb-2' : 'mt-5'}>
      {items.map(item => {
        const caption = `${item.quantity > 1 ? `${item.quantity} × ` : ''}${item.name}`
        const figure = (
          <figure className="flex flex-col items-center text-center">
            <NftCheckoutImage image={item.image} name={item.name} imageAlt="" loading={compact ? 'lazy' : undefined}
              className={compact ? 'mb-1 block h-40 w-auto max-w-full rounded-lg border border-smoke-400 object-contain'
                : 'mb-2 block h-auto max-h-44 w-auto max-w-full border border-smoke-400 object-contain'}
              fallback={compact ? <span aria-hidden="true" className="mb-1 flex h-40 w-40 items-center justify-center rounded-lg border border-smoke-300 text-sm text-smoke-500">#{item.tierId}</span> : null} />
            <figcaption className={compact ? 'wrap-anywhere text-xs font-medium leading-snug text-ink' : 'wrap-anywhere text-sm font-medium leading-snug text-ink'}>
              {caption}
            </figcaption>
          </figure>
        )
        return (
          <li key={item.href ?? item.tierId} className={compact ? 'w-40 max-w-full shrink-0' : multiple ? 'w-44 max-w-full shrink-0' : undefined}>
            {item.href ? <a href={item.href} onClick={item.here ? openHere : undefined} className="block hover:underline focus-visible:underline">{figure}</a> : figure}
          </li>
        )
      })}
    </ul>
  )
}
