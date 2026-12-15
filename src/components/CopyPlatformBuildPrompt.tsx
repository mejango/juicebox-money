'use client'

import { useCopy } from '@/hooks/useCopy'
import { PLATFORM_BUILD_PROMPT } from '@/lib/build-prompt'

export function CopyPlatformBuildPrompt() {
  const { state, copy } = useCopy()

  return (
    <button
      type="button"
      onClick={() => copy(PLATFORM_BUILD_PROMPT)}
      className="font-medium text-bluebs-700 underline decoration-bluebs-300 underline-offset-4 hover:text-bluebs-800"
    >
      {state === 'copied' ? 'Build prompt copied' : state === 'failed' ? "Couldn't copy" : 'Copy the build prompt'}
    </button>
  )
}
