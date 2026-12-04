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
      className="-mb-3 inline-flex min-h-11 items-center self-end rounded-lg text-sm text-smoke-700 transition-colors hover:text-ink hover:underline sm:absolute sm:-top-0.5 sm:right-0 sm:mb-0"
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
      {copied ? 'Copied' : 'Copy audit prompt'}
    </button>
  )
}
