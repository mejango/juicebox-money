'use client'

import { useRef, useState } from 'react'
import { projectAuditPrompt } from '@/lib/project-audit-prompt'

/** Copies the canonical project's audit prompt from its header. */
export function CopyProjectAuditPrompt({ urn }: { urn: string }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  return (
    <button
      type="button"
      className="absolute right-0 top-0 inline-flex min-h-11 min-w-11 items-start justify-end rounded text-xs font-normal text-smoke-500 transition-colors hover:text-ink hover:underline sm:items-center"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(projectAuditPrompt(urn))
          setCopied(true)
          if (timer.current) clearTimeout(timer.current)
          timer.current = setTimeout(() => setCopied(false), 2000)
        } catch {
          // Clipboard unavailable; leave the label unchanged.
        }
      }}
    >
      <span className="rounded-md border border-smoke-300 px-1.5 py-0.5">
        {copied ? 'Copied' : 'Copy audit prompt'}
      </span>
    </button>
  )
}
