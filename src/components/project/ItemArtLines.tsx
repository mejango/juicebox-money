'use client'

import { NftCheckoutImage } from '@/components/project/NftCheckoutImage'

/** A review row's `lines`, each beside its item's artwork. The SDK carries the extra field to the review untouched; it is display only. */
export type ItemArtRow = { lineImages?: readonly (string | null)[] }

/** Bought items, one per line beside its artwork, under the value they come with. */
export function ItemArtLines({ lines, images }: { lines: readonly string[]; images: readonly (string | null | undefined)[] }) {
  return (
    <ul className="mt-1.5 space-y-1.5 font-normal">
      {lines.map((line, index) => (
        <li key={index} className="flex min-w-0 items-center gap-2">
          <span aria-hidden className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-smoke-200 bg-white">
            <NftCheckoutImage image={images[index]} name={line} imageAlt="" className="h-full w-full object-contain" fallback={null} />
          </span>
          <span className="min-w-0 wrap-anywhere">{line}</span>
        </li>
      ))}
    </ul>
  )
}
