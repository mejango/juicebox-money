'use client'

import { useState } from 'react'

type LaunchReviewModule = typeof import('@/lib/launch-review')
type LaunchAuditSnapshot = { rawJson: string; prompt: string }

/**
 * The launch's raw settings and a prompt for the user's own AI holding them beside the summary.
 * Both are compiled from the settings as they stand at each render and click, never kept.
 */
export function LaunchAudit({ compile }: { compile: (review: LaunchReviewModule) => LaunchAuditSnapshot }) {
  const [review, setReview] = useState<LaunchReviewModule | null>(null)
  const [open, setOpen] = useState(false)
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle')
  const load = () => import('@/lib/launch-review').then(module => (setReview(module), module))
  const raw = (): string => {
    if (!review) return 'Loading…'
    try {
      return compile(review).rawJson
    } catch {
      return 'Finish the launch settings to see them here.'
    }
  }
  return (
    <div className="mt-4 rounded-xl border border-smoke-200 px-4 py-3">
      <details
        onToggle={(event) => {
          setOpen(event.currentTarget.open)
          if (event.currentTarget.open && !review) void load()
        }}
      >
        <summary className="cursor-pointer py-1.5 text-sm font-medium text-smoke-700">Raw launch settings</summary>
        <p className="mt-1 text-xs text-smoke-700">
          What each chain&apos;s transaction is built from. Amounts are in the token&apos;s smallest unit.
          Start times that are not scheduled are set when the launch starts. The calldata is shown when you sign.
        </p>
        <pre tabIndex={0} className="mt-2 max-h-72 overflow-auto rounded-lg bg-smoke-75 p-3 text-[11px] leading-relaxed">
          {open ? raw() : null}
        </pre>
      </details>
      <button
        type="button"
        className="btn-link mt-2 block min-h-[36px] text-xs"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(compile(review ?? (await load())).prompt)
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
