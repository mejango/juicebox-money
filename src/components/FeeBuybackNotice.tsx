'use client'

import { feeMessage, feeReceipt } from '@bananapus/nana-sdk-core/v6/fee-buyback'
import type { useFeeBuybackReview } from '@bananapus/nana-sdk-core/review/react'

export function FeeBuybackNotice({
  review,
}: {
  review: ReturnType<typeof useFeeBuybackReview>
}) {
  const { status, fees } = review.result
  const receipts = fees.filter(fee => fee.route !== 'unknown')
  const hasRate = status === 'ready' || status === 'fallback'
  if (!review.enabled || status === 'none' || (!hasRate && !receipts.length)) return null
  return (
    <section
      aria-label="Fee token return"
      className="my-3 rounded-lg border p-3 text-sm"
    >
      {hasRate && (
        <p role="status">
          {review.busy ? 'Checking fee return…' : feeMessage(review.result)}
        </p>
      )}
      {receipts.map(fee => <p key={fee.key}>{feeReceipt(fee)}</p>)}
      {hasRate && review.settled ? (
        <p className="mt-1 text-xs">
          {review.waiting && review.result.status !== 'ready' ? 'Waiting. ' : ''}
          {review.autoRefresh
            ? 'Checking new blocks automatically.'
            : 'Automatic checks unavailable.'}{' '}
          {review.result.checkedAt
            ? `Last checked ${new Date(review.result.checkedAt).toLocaleTimeString()}.`
            : ''}
        </p>
      ) : null}
      {review.result.status === 'fallback' && !review.waiting ? (
        <button type="button" className="mt-2 underline" onClick={review.wait}>
          Wait for better rate
        </button>
      ) : null}
    </section>
  )
}
