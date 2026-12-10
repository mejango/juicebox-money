import { PaymentProcessingArtwork } from '@/components/project/PaymentProcessingArtwork'
import { displayChainName, explorerTxUrl } from '@/lib/chainDisplay'
import type { RelayrPendingSession } from '@/lib/relayr'

export type RelayrPaymentState = Pick<RelayrPendingSession, 'paymentHash' | 'paymentChainId' | 'paymentStatus'>

/** Receipt and explorer evidence shared by live reviews and saved network payments. */
export function RelayrPaymentProgress({ paymentHash, paymentChainId, paymentStatus, stopped = false, receiptConfirmed = false }: RelayrPaymentState & { stopped?: boolean; receiptConfirmed?: boolean }) {
  if (paymentStatus !== 'submitted' && paymentStatus !== 'confirmed' && paymentStatus !== 'reverted') return null
  const name = paymentChainId == null ? null : displayChainName(paymentChainId)
  const href = paymentHash && paymentChainId != null ? explorerTxUrl(paymentChainId, paymentHash) : null
  const network = name ? ` on ${name}` : ''
  const summary = paymentStatus === 'reverted' ? `Payment reverted${network}.`
    : paymentStatus === 'submitted' ? `Payment submitted${network}.`
    : receiptConfirmed ? `Payment confirmed${network}.` : `Funding transaction${network}.`
  return (
    <span className="mt-3 block min-w-0 text-center text-sm text-bluebs-700">
      {paymentStatus !== 'reverted' && <PaymentProcessingArtwork />}
      <span className="mt-2 block">
        {summary}{' '}
        {paymentStatus === 'reverted' ? '' : stopped ? 'Check again for the latest status.' : paymentStatus === 'confirmed' ? 'Checking destination transactions.' : 'Confirming onchain…'}
      </span>
      {paymentHash && (href ? (
        <a href={href} target="_blank" rel="noreferrer" aria-label={`View payment on ${name}`} title={paymentHash}
          className="mt-1 block break-all font-mono text-xs underline">{paymentHash}</a>
      ) : <span className="mt-1 block break-all font-mono text-xs">{paymentHash}</span>)}
    </span>
  )
}
