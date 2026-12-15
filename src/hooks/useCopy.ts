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
  const copy = (text: string) => {
    navigator.clipboard.writeText(text).then(() => setState('copied'), () => setState('failed'))
  }
  return { state, copy }
}
