'use client'

import { Suspense, use, useRef, useState } from 'react'
import { projectAuditPrompt } from '@/lib/project-audit-prompt'
import { track, type AnalyticsEvent } from '@/lib/analytics'

function CopyButton({ label, text, accent = false, event }: { label: string; text: () => string; accent?: boolean; event: AnalyticsEvent }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  return (
    <button
      type="button"
      className={`inline-flex min-h-7 items-center justify-end rounded text-xs font-normal transition-colors hover:underline ${accent ? 'text-bluebs-600 hover:text-bluebs-700' : 'text-smoke-500 hover:text-ink'}`}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text())
          track(event)
          setCopied(true)
          if (timer.current) clearTimeout(timer.current)
          timer.current = setTimeout(() => setCopied(false), 2000)
        } catch {
          // Clipboard unavailable; leave the label unchanged.
        }
      }}
    >
      <span className={`rounded-md border px-1.5 py-0.5 ${accent ? 'border-bluebs-200' : 'border-smoke-300'}`}>{copied ? 'Copied' : label}</span>
    </button>
  )
}

// Link previewers cache a card per URL, so the shared link carries the card's version:
// a post after the numbers change gets a fresh card, and unchanged numbers reuse the cached one.
function ShareLink({ path, version }: { path: string; version: Promise<string> }) {
  const v = use(version)
  return <CopyButton accent event="Share Link Copied" label="Share" text={() => `${window.location.origin}${path}?v=${encodeURIComponent(v)}`} />
}

/** The project header's copy actions: the share link (when given) above the audit prompt. */
export function CopyProjectAuditPrompt({ urn, share }: { urn: string; share?: { path: string; version: Promise<string> } }) {
  return (
    <div className="absolute right-0 top-0 flex flex-col items-end gap-1">
      {share ? (
        <Suspense fallback={<CopyButton accent event="Share Link Copied" label="Share" text={() => `${window.location.origin}${share.path}`} />}>
          <ShareLink path={share.path} version={share.version} />
        </Suspense>
      ) : null}
      <CopyButton event="Audit Prompt Copied" label="Copy audit prompt" text={() => projectAuditPrompt(urn)} />
    </div>
  )
}
