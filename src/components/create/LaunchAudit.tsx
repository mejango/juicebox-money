'use client'

import { useState } from 'react'

type LaunchAuditSnapshot = { rawJson: string; prompt: string }

/**
 * The launch's raw settings and a prompt for the user's own AI holding them beside the summary.
 * While the raw settings are open, the prompt copied is the one built from what is on screen.
 */
export function LaunchAudit({ load }: { load: () => Promise<LaunchAuditSnapshot> }) {
  const [shown, setShown] = useState<LaunchAuditSnapshot | { error: true } | null>(null)
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle')
  return (
    <div>
      <details
        onToggle={(event) => {
          if (!event.currentTarget.open) return setShown(null)
          load().then(setShown, () => setShown({ error: true }))
        }}
      >
        <summary className="cursor-pointer text-sm font-medium text-smoke-700">Raw launch settings</summary>
        <p className="mt-1 text-xs text-smoke-700">
          What each chain&apos;s transaction is built from. Amounts are in the token&apos;s smallest unit.
          Start times that are not scheduled are set when the launch starts. The calldata is shown when you sign.
        </p>
        <pre className="mt-2 max-h-72 overflow-auto rounded-lg bg-smoke-75 p-3 text-[11px] leading-relaxed">
          {!shown ? 'Loading…' : 'error' in shown ? 'Finish the launch settings to see them here.' : shown.rawJson}
        </pre>
      </details>
      <button
        type="button"
        className="btn-link min-h-[36px] text-xs"
        onClick={async () => {
          try {
            const snapshot = shown && !('error' in shown) ? shown : await load()
            await navigator.clipboard.writeText(snapshot.prompt)
            setCopy('copied')
          } catch {
            setCopy('failed')
          }
          window.setTimeout(() => setCopy('idle'), 2200)
        }}
      >
        {copy === 'copied'
          ? 'Prompt copied — paste into your LLM'
          : copy === 'failed'
            ? 'Could not copy: finish the launch settings first'
            : '[copy launch audit prompt]'}
      </button>
    </div>
  )
}
