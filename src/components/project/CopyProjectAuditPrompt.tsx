'use client'

import { Suspense, use } from 'react'
import { projectAuditPrompt } from '@/lib/project-audit-prompt'
import { track, type AnalyticsEvent } from '@/lib/analytics'
import { LinkIcon } from '@/components/LinkIcon'
import { useCopy } from '@/hooks/useCopy'

/** The link icon (Share) or a blue text link named by `label`; either briefly says whether the copy worked. */
function CopyButton({ label, text, icon = false, event }: { label: string; text: () => string; icon?: boolean; event: AnalyticsEvent }) {
  const { state, copy } = useCopy()
  return (
    <button
      type="button"
      aria-label={icon && state === 'idle' ? label : undefined}
      title={icon ? label : undefined}
      className={`inline-flex items-center whitespace-nowrap text-xs text-bluebs-600 hover:text-bluebs-700 active:opacity-50 ${icon ? 'min-h-11 min-w-11 justify-center px-1' : 'font-medium hover:underline'}`}
      onClick={() => copy(text(), () => track(event))}
    >
      {state === 'copied' ? 'Copied' : state === 'failed' ? "Couldn't copy" : icon ? <LinkIcon /> : label}
    </button>
  )
}

// Link previewers cache a card per URL, so the shared link carries the card's version:
// a post after the numbers change gets a fresh card, and unchanged numbers reuse the cached one.
function VersionedShareLink({ path, version }: { path: string; version: Promise<string> }) {
  const v = use(version)
  return <CopyButton icon event="Share Link Copied" label="Share" text={() => `${window.location.origin}${path}?v=${encodeURIComponent(v)}`} />
}

/** The project header's share link, at its top right. Its tap area reaches past the corner so the icon lines up with the content. */
export function ProjectShareLink({ path, version }: { path: string; version: Promise<string> }) {
  return (
    <div className="absolute -right-2.5 -top-2">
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
