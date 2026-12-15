'use client'

import { useCopy } from '@/hooks/useCopy'

/**
 * "All open source, audit the code with your AI." — the link copies the
 * system audit prompt (ported from website/) to the clipboard so anyone can
 * paste it into their AI and audit the protocol themselves.
 */
export function AuditPromptLink({ className }: { className?: string }) {
  const { state, copy } = useCopy()
  return (
    <p className={className}>
      100% open source,{' '}
      <button
        type="button"
        onClick={async () => {
          const { AUDIT_PROMPT } = await import('@/lib/audit-prompt')
          copy(AUDIT_PROMPT)
        }}
        // The 44px tap target comes from padding cancelled by negative margins,
        // so a wrapped link keeps the paragraph's own line spacing instead of
        // opening a gap above it.
        className="-my-3 inline-block max-w-full py-3 text-balance underline decoration-smoke-400 underline-offset-2 hover:text-ink"
      >
        {state === 'copied' ? 'AI prompt copied to clipboard.' : state === 'failed' ? "Couldn't copy" : 'audit or create with your\u00a0AI.'}
      </button>
    </p>
  )
}
