import { useState } from 'react'
import { hasUnexecutedSafeCall, type AuthorityProgress, type AuthorityResult } from '@/lib/authority'
import type { RelayrStepProgress } from '@/lib/relayr'

/** Journaled editors keep their own preparation and recovery around an authority run. */
export function useAuthorityFeedback() {
  const [feedback, setFeedback] = useState<{
    message: string | null
    index?: number
    relayrProgress?: RelayrStepProgress
    receiptPending?: boolean
    queued?: boolean
  }>({ message: null })
  return {
    ...feedback,
    setStatus: (message: string | null) => setFeedback({ message }),
    onProgress: (progress: AuthorityProgress) => setFeedback(progress),
    finish: (result: AuthorityResult, message: string) =>
      setFeedback({ message, queued: hasUnexecutedSafeCall(result) }),
  }
}
