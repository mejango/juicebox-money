'use client'

import { useId, useState } from 'react'
import { ManualCopyField } from './ManualCopyField'

/** The user chooses what to share and where. Copying a shop link always gives just the URL. */
export function ShareActions({ mode, text, url, title }: {
  mode: 'item' | 'payment'
  text: string
  url: string
  title: string
}) {
  const id = useId()
  const [feedback, setFeedback] = useState<'copied' | 'manual' | 'email' | null>(null)
  const link = new URL(url, typeof window === 'undefined' ? 'https://juicebox.money' : window.location.href).href
  const post = `${text}\n${link}`
  const item = mode === 'item'
  const payload = item ? link : post
  const nativeShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function'
  const secondary = 'btn-secondary min-h-11 px-4 text-sm'

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(payload)
      setFeedback('copied')
    } catch {
      setFeedback('manual')
    }
  }
  const moreOptions = async () => {
    if (feedback === 'email') { setFeedback(null); return }
    setFeedback(null)
    if (nativeShare) {
      try {
        await navigator.share({ title, text, url: link })
        return
      } catch (error) {
        if (error && typeof error === 'object' && 'name' in error && error.name === 'AbortError') return
      }
    }
    setFeedback('email')
  }
  return <div className="flex flex-wrap items-center justify-end gap-2">
    <button type="button" className="btn-primary min-h-11 px-4 text-sm" onClick={copy}>{item ? 'Copy link' : 'Copy post'}</button>
    {item ? <a className={secondary} href={`https://x.com/intent/post?${new URLSearchParams({ text, url: link })}`}
      target="_blank" rel="noopener noreferrer">Post on X</a> : null}
    {item || nativeShare ? <button type="button" className={secondary} onClick={moreOptions}>{item ? 'More options' : 'Share…'}</button> : null}
    {feedback === 'email' ? <div className="basis-full text-right">
      <a className={secondary} href={`mailto:?subject=${encodeURIComponent(title)}&body=${encodeURIComponent(post)}`}>Email</a>
    </div> : null}
    {feedback === 'copied' ? <span role="status" className="basis-full text-right text-xs text-smoke-700">Copied to clipboard</span> : null}
    {feedback === 'manual' ? <div className="basis-full text-left text-sm">
      <ManualCopyField id={id} label="Select and copy to share" value={payload} />
    </div> : null}
  </div>
}
