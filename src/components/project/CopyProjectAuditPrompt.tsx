'use client'

import { Suspense, use, useRef, useState } from 'react'
import { projectAuditPrompt } from '@/lib/project-audit-prompt'
import { track, type AnalyticsEvent } from '@/lib/analytics'
import { LinkIcon } from '@/components/LinkIcon'

/** The link icon (Share) or a blue text link named by `label`; either reads "Copied" for two seconds after a copy. */
function CopyButton({ label, text, icon = false, event }: { label: string; text: () => string; icon?: boolean; event: AnalyticsEvent }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  return (
    <button
      type="button"
      aria-label={icon && !copied ? label : undefined}
      title={icon ? label : undefined}
      className={`inline-flex items-center text-xs text-bluebs-600 hover:text-bluebs-700 ${icon ? 'min-h-7 min-w-6 justify-center px-1' : 'font-medium hover:underline'}`}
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
      {copied ? 'Copied' : icon ? <LinkIcon /> : label}
    </button>
  )
}

// Link previewers cache a card per URL, so the shared link carries the card's version:
// a post after the numbers change gets a fresh card, and unchanged numbers reuse the cached one.
function VersionedShareLink({ path, version }: { path: string; version: Promise<string> }) {
  const v = use(version)
  return <CopyButton icon event="Share Link Copied" label="Share" text={() => `${window.location.origin}${path}?v=${encodeURIComponent(v)}`} />
}

/** The project header's share link, at its top right. */
export function ProjectShareLink({ path, version }: { path: string; version: Promise<string> }) {
  return (
    <div className="absolute right-0 top-0">
      <Suspense fallback={<CopyButton icon event="Share Link Copied" label="Share" text={() => `${window.location.origin}${path}`} />}>
        <VersionedShareLink path={path} version={version} />
      </Suspense>
    </div>
  )
}

/** Copies the project's audit prompt; styled like a section's "See all" link. */
export function CopyProjectAuditPrompt({ urn }: { urn: string }) {
  return <CopyButton event="Audit Prompt Copied" label="Copy audit prompt" text={() => projectAuditPrompt(urn)} />
}
