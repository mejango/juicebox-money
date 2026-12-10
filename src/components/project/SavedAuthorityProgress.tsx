import { TxSteps } from '@/components/ui/TxSteps'
import { RelayrPaymentProgress } from '@/components/ui/RelayrPaymentProgress'
import type { RelayrPendingSession, RelayrStepProgress } from '@/lib/relayr'
import { displayChainName } from '@/lib/chainDisplay'

export function destinationSteps(destinations: readonly { chainId: number }[], label: string) {
  return destinations.map(({ chainId }) => ({ key: String(chainId), title: `${label} on ${displayChainName(chainId)}` }))
}

export function SavedAuthorityProgress({ session, progress, stopped, steps = [] }: {
  session?: RelayrPendingSession | null
  progress?: RelayrStepProgress
  stopped: boolean
  steps?: ReturnType<typeof destinationSteps>
}) {
  if (stopped && session?.discardable) return null
  if (progress) return <TxSteps steps={steps} activeIndex={-1} relayrProgress={progress} stopped={stopped} />
  if (!session?.paymentHash || session.paymentUnmatched || session.discardable) return null
  return <RelayrPaymentProgress paymentHash={session.paymentHash} paymentChainId={session.paymentChainId} paymentStatus={session.paymentStatus} stopped={stopped} />
}
