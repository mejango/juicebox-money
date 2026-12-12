'use client'

import { useSyncExternalStore } from 'react'

const QUERY = '(max-width: 800px)'
// No matchMedia (old browsers, test renderers): the desktop layout.
const query = () => (typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(QUERY) : null)

/** The single-column layout: phones, where the feed is its own Latest tab. False on the server. */
export function useNarrowScreen() {
  return useSyncExternalStore(
    change => {
      const list = query()
      list?.addEventListener('change', change)
      return () => list?.removeEventListener('change', change)
    },
    () => query()?.matches ?? false,
    () => false,
  )
}
