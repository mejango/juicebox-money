'use client'

import { useEffect, useId, useState } from 'react'
import { ManualCopyField } from './ManualCopyField'

/** Shares on an explicit click and keeps the full post available when the browser denies clipboard access. */
export function ShareButton({ label, copyLink, text, url, title, className = 'btn-secondary min-h-11 px-4 text-sm' }: {
  label: string
  copyLink?: boolean
  text: string
  url: string
  title?: string
  className?: string
}) {
  const id = useId()
  const [hasNativeShare, setHasNativeShare] = useState(true)
  useEffect(() => { setHasNativeShare(typeof navigator.share === 'function') }, [])
  const [feedback, setFeedback] = useState<{ copied: true } | { manualText: string } | null>(null)
  const href = () => new URL(url, window.location.href).href
  const copy = async (post: string) => {
    setFeedback(null)
    try {
      await navigator.clipboard.writeText(post)
      setFeedback({ copied: true })
    } catch {
      setFeedback({ manualText: post })
    }
  }
  const share = async () => {
    setFeedback(null)
    const link = href()
    if (navigator.share) {
      try {
        await navigator.share({ text, url: link, title })
        return
      } catch (error) {
        if (error && typeof error === 'object' && 'name' in error && error.name === 'AbortError') return
      }
    }
    await copy([text, link].filter(Boolean).join('\n'))
  }
  return <>
    {copyLink ? <button type="button" className={className} onClick={() => void copy(href())}>Copy link</button> : null}
    {hasNativeShare || !copyLink ? <button type="button" className={copyLink ? 'btn-secondary min-h-11 px-4 text-sm' : className} onClick={share}>{label}</button> : null}
    {feedback && 'copied' in feedback ? <span role="status" className="text-xs text-smoke-700">Copied to clipboard</span> : null}
    {feedback && 'manualText' in feedback ? <div className="basis-full text-sm">
      <ManualCopyField id={id} label="Select and copy to share" value={feedback.manualText} />
    </div> : null}
  </>
}
