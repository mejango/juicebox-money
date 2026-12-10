export const RECEIPT_PENDING_LINE = 'Waiting for onchain confirmation…'

/** The original animated orange from the Juicebox payment confirmation. */
export function PaymentProcessingArtwork() {
  return <picture className="block">
    <source media="(prefers-reduced-motion: reduce)" srcSet="/assets/orange-juice-yoyo-still.webp" />
    <img src="/assets/orange-juice-yoyo.webp" alt="" width={144} height={144}
      className="mx-auto h-32 w-32 object-contain" />
  </picture>
}
