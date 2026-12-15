import { useState } from 'react'
import { hasUnexecutedSafeCall, type AuthorityProgress, type AuthorityResult } from '@/lib/authority'
import { RELAYR_SIGNING_INTRO } from '@/components/ui/TxSteps'
import type { RelayrStepProgress } from '@/lib/relayr'

/** Journaled editors keep their own preparation and recovery around an authority run. */
export function useAuthorityFeedback() {
  const [feedback, setFeedback] = useState<{
    message: string | null
    kind?: AuthorityProgress['kind']
    index?: number
    relayrProgress?: RelayrStepProgress
    receiptPending?: boolean
    queued?: boolean
  }>({ message: null })
  return {
    ...feedback,
    /** A relayed run says so from its first progress, before any request is signed. */
    stepsIntro: feedback.kind === 'relayr' && !feedback.relayrProgress ? RELAYR_SIGNING_INTRO : undefined,
    setStatus: (message: string | null) => setFeedback({ message }),
    onProgress: (progress: AuthorityProgress) => setFeedback(progress),
    finish: (result: AuthorityResult, message: string) =>
      setFeedback({ message, queued: hasUnexecutedSafeCall(result) }),
  }
}
