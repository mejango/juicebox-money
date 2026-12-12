'use client'

import { Suspense, use, useRef, useState } from 'react'
import { projectAuditPrompt } from '@/lib/project-audit-prompt'

function CopyButton({ label, text }: { label: string; text: () => string }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  return (
    <button
      type="button"
      className="inline-flex min-h-11 min-w-11 items-start justify-end rounded text-xs font-normal text-smoke-500 transition-colors hover:text-ink hover:underline sm:items-center"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text())
          setCopied(true)
          if (timer.current) clearTimeout(timer.current)
          timer.current = setTimeout(() => setCopied(false), 2000)
        } catch {
          // Clipboard unavailable; leave the label unchanged.
        }
      }}
    >
      <span className="rounded-md border border-smoke-300 px-1.5 py-0.5">{copied ? 'Copied' : label}</span>
    </button>
  )
}

// Link previewers cache a card per URL, so the shared link carries the card's version:
// a post after the numbers change gets a fresh card, and unchanged numbers reuse the cached one.
function ShareLink({ path, version }: { path: string; version: Promise<string> }) {
  const v = use(version)
  return <CopyButton label="Share" text={() => `${window.location.origin}${path}?v=${encodeURIComponent(v)}`} />
}

/** The project header's copy actions: the share link (when given) above the audit prompt. */
export function CopyProjectAuditPrompt({ urn, share }: { urn: string; share?: { path: string; version: Promise<string> } }) {
  return (
    <div className="absolute right-0 top-0 flex flex-col items-end">
      {share ? (
        <Suspense fallback={<CopyButton label="Share" text={() => `${window.location.origin}${share.path}`} />}>
          <ShareLink path={share.path} version={share.version} />
        </Suspense>
      ) : null}
      <CopyButton label="Copy audit prompt" text={() => projectAuditPrompt(urn)} />
    </div>
  )
}
