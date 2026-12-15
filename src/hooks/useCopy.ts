'use client'

import { useEffect, useState } from 'react'

/** Copy text and say what happened: "copied" only once the write succeeds, "failed" when the browser refuses. */
export function useCopy() {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  useEffect(() => {
    if (state === 'idle') return
    const timer = setTimeout(() => setState('idle'), 1500)
    return () => clearTimeout(timer)
  }, [state])
  const copy = async (text: string, onCopied?: () => void) => {
    try {
      // Throws too where the browser has no clipboard.
      await navigator.clipboard.writeText(text)
    } catch {
      setState('failed')
      return
    }
    setState('copied')
    onCopied?.()
  }
  return { state, copy }
}
