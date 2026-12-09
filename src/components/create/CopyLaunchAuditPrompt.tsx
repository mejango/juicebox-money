'use client'

import { useState } from 'react'

/** Copies a prompt holding this launch's summary and its exact settings, for the user's own AI to check. */
export function CopyLaunchAuditPrompt({ prompt }: { prompt: () => Promise<string> }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  return (
    <button
      type="button"
      className="btn-link min-h-[36px] text-xs"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(await prompt())
          setState('copied')
        } catch {
          setState('failed')
        }
        window.setTimeout(() => setState('idle'), 2200)
      }}
    >
      {state === 'copied'
        ? 'Prompt copied — paste into your LLM'
        : state === 'failed'
          ? 'Could not copy: finish the launch settings first'
          : '[copy launch audit prompt]'}
    </button>
  )
}
