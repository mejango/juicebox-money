'use client'

import { useEffect, useState } from 'react'

/** How a project description is styled, on its page and in the create form's preview. */
export const RICH_CONTENT_CLASS =
  'text-sm leading-relaxed text-ink/90 [&>*+*]:mt-3 [&_a]:break-words [&_a]:font-medium [&_a]:text-bluebs-600 [&_a]:underline [&_a]:underline-offset-2 [&_blockquote]:border-l-2 [&_blockquote]:border-smoke-300 [&_blockquote]:pl-3 [&_code]:rounded [&_code]:bg-smoke-100 [&_code]:px-1 [&_code]:font-mono [&_code]:text-[0.9em] [&_h1]:text-xl [&_h1]:font-semibold [&_h2]:text-lg [&_h2]:font-semibold [&_h3]:text-base [&_h3]:font-semibold [&_h4]:font-semibold [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-smoke-100 [&_pre]:p-3 [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_img]:rounded-lg [&_li+li]:mt-1 [&_ol]:list-decimal [&_ol]:pl-5 [&_strong]:font-semibold [&_ul]:list-disc [&_ul]:pl-5'

/**
 * Hydration-safe rich project content. The server and first client render use
 * already escaped React text; DOMPurify replaces it with the allowlisted HTML
 * only after a browser DOM exists. The sanitizer (marked and DOMPurify) loads
 * with that effect, not with the page.
 */
export function RichContent({
  html,
  fallback,
  className = '',
}: {
  html: string
  fallback: string[]
  className?: string
}) {
  const [sanitized, setSanitized] = useState<{
    source: string
    html: string
  } | null>(null)
  const sanitizedHtml = sanitized?.source === html ? sanitized.html : null

  useEffect(() => {
    let live = true
    void import('@/lib/rich-content-sanitize').then(({ sanitizeRichContent }) => {
      if (live) setSanitized({ source: html, html: sanitizeRichContent(html) })
    }, () => {
      // The sanitizer's chunk failed: the escaped plain-text paragraphs stay.
    })
    return () => {
      live = false
    }
  }, [html])

  if (sanitizedHtml === null) {
    return (
      <div className={className}>
        {fallback.map((paragraph, index) => (
          <p key={index}>{paragraph}</p>
        ))}
      </div>
    )
  }

  return (
    <div
      className={className}
      // This is the single reviewed HTML boundary. sanitizeRichContent()
      // (lib/rich-content-sanitize.ts) returns only its explicit allowlist.
      dangerouslySetInnerHTML={{ __html: sanitizedHtml }}
    />
  )
}
