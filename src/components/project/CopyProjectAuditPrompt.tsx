'use client'

import { Suspense, use, useLayoutEffect, useRef, useState } from 'react'
import { projectAuditPrompt } from '@/lib/project-audit-prompt'
import { track, type AnalyticsEvent } from '@/lib/analytics'
import { LinkIcon } from '@/components/LinkIcon'

/** A text label, or (Share) the link icon named by `label`; either reads "Copied" for two seconds after a copy. */
function CopyButton({ label, text, accent = false, icon = false, event }: { label: string; text: () => string; accent?: boolean; icon?: boolean; event: AnalyticsEvent }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  return (
    <button
      type="button"
      aria-label={icon && !copied ? label : undefined}
      title={icon ? label : undefined}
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
      {icon ? (
        <span className="inline-flex min-w-6 items-center justify-center px-1 py-0.5">{copied ? 'Copied' : <LinkIcon />}</span>
      ) : (
        <span className={`rounded-md border px-1.5 py-0.5 ${accent ? 'border-bluebs-200' : 'border-smoke-300'}`}>{copied ? 'Copied' : label}</span>
      )}
    </button>
  )
}

// Link previewers cache a card per URL, so the shared link carries the card's version:
// a post after the numbers change gets a fresh card, and unchanged numbers reuse the cached one.
function ShareLink({ path, version }: { path: string; version: Promise<string> }) {
  const v = use(version)
  return <CopyButton accent icon event="Share Link Copied" label="Share" text={() => `${window.location.origin}${path}?v=${encodeURIComponent(v)}`} />
}

/**
 * Side by side (audit prompt, then share) when the logo and the title's first line leave room beside them;
 * stacked (share above) when a narrow phone or a long title reaches into that space.
 */
function useFitsInRow() {
  const ref = useRef<HTMLDivElement>(null)
  const [row, setRow] = useState(false)
  useLayoutEffect(() => {
    const actions = ref.current
    const header = actions?.parentElement
    const title = header?.querySelector('h1')
    const logo = actions?.nextElementSibling
    if (!actions || !header || !title || !logo || typeof ResizeObserver === 'undefined') return
    const measure = () => {
      const buttons = [...actions.children] as HTMLElement[]
      const width = buttons.reduce((sum, button) => sum + button.offsetWidth, 0) + 4 * (buttons.length - 1)
      const box = actions.getBoundingClientRect()
      const range = document.createRange()
      range.selectNodeContents(title)
      // What sits beside the row: the logo, and the title's lines that start within the row's height
      // (on phones the title sits below the logo, so only the logo counts).
      const besideRight = Math.max(logo.getBoundingClientRect().right, ...[...range.getClientRects()]
        .filter(line => line.top < box.top + 32)
        .map(line => line.right))
      setRow(box.right - besideRight >= width + 16)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(header)
    observer.observe(title)
    observer.observe(logo)
    observer.observe(actions)
    return () => observer.disconnect()
  }, [])
  return { ref, row }
}

/** The project header's copy actions: the share link (when given) and the audit prompt. */
export function CopyProjectAuditPrompt({ urn, share }: { urn: string; share?: { path: string; version: Promise<string> } }) {
  const { ref, row } = useFitsInRow()
  return (
    <div ref={ref} className={`absolute right-0 top-0 flex gap-1 ${row ? 'flex-row-reverse items-center' : 'flex-col items-end'}`}>
      {share ? (
        <Suspense fallback={<CopyButton accent icon event="Share Link Copied" label="Share" text={() => `${window.location.origin}${share.path}`} />}>
          <ShareLink path={share.path} version={share.version} />
        </Suspense>
      ) : null}
      <CopyButton event="Audit Prompt Copied" label="Copy audit prompt" text={() => projectAuditPrompt(urn)} />
    </div>
  )
}
