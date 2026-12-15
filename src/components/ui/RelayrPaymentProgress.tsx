import { PaymentProcessingArtwork } from '@/components/project/PaymentProcessingArtwork'
import { displayChainName, explorerTxUrl } from '@/lib/chainDisplay'
import type { RelayrPendingSession, RelayrProgress } from '@/lib/relayr'
import { RECEIPT_PENDING_LINE } from '@/lib/tx-lines'
import { LoadingText } from './LoadingText'

export type RelayrPaymentState = Pick<RelayrPendingSession, 'paymentHash' | 'paymentChainId' | 'paymentStatus'>

/** Receipt and destination checks have their own status under the artwork. */
export function showsRelayrPayment(event?: RelayrProgress): boolean {
  if (event?.phase === 'payment-submitted' || event?.phase === 'payment-confirmed') return true
  return event?.phase === 'executing' && event.paymentStatus !== 'sending' && event.paymentStatus !== 'unpaid'
}

/** Receipt and explorer evidence shared by live reviews and saved network payments. */
export function RelayrPaymentProgress({
  paymentHash, paymentChainId, paymentStatus, stopped = false, receiptConfirmed = false, checkingDestinations = false,
}: RelayrPaymentState & { stopped?: boolean; receiptConfirmed?: boolean; checkingDestinations?: boolean }) {
  const checking = checkingDestinations && !stopped
  if (!checking && paymentStatus !== 'submitted' && paymentStatus !== 'confirmed' && paymentStatus !== 'reverted') return null
  const name = paymentChainId == null ? null : displayChainName(paymentChainId)
  const href = paymentHash && paymentChainId != null ? explorerTxUrl(paymentChainId, paymentHash) : null
  const network = name ? ` on ${name}` : ''
  let summary = ''
  let status = ''
  if (paymentStatus === 'reverted') {
    summary = `Payment reverted${network}.`
  } else if (paymentStatus === 'submitted') {
    summary = `Payment submitted${network}.`
    status = RECEIPT_PENDING_LINE
  } else if (paymentStatus === 'confirmed') {
    summary = receiptConfirmed ? `Payment confirmed${network}.` : `Funding transaction${network}.`
    status = 'Checking destination transactions…'
  }
  if (checking && paymentStatus !== 'submitted') status = 'Checking destination transactions…'
  if (stopped && status) status = 'Check again for the latest status.'
  return (
    <div className="mt-3 min-w-0 text-center text-sm text-bluebs-700">
      {(checking || paymentStatus !== 'reverted') && <PaymentProcessingArtwork />}
      <span role="status" className="mt-2 block">
        {summary ? <span className="block">{summary}</span> : null}
        {status ? <span className="mt-1 block"><LoadingText text={status} active={!stopped} /></span> : null}
      </span>
      {paymentHash && (href ? (
        <a href={href} target="_blank" rel="noreferrer" aria-label={`View payment on ${name}`} title={paymentHash}
          className="mt-1 inline-block text-xs underline">View transaction</a>
      ) : <details className="mt-1 text-xs">
        <summary className="cursor-pointer underline">Transaction details</summary>
        <span className="break-all font-mono">{paymentHash}</span>
      </details>)}
    </div>
  )
}
