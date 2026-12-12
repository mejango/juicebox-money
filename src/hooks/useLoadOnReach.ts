'use client'

import { useEffect, useRef } from 'react'

/**
 * Infinite scroll: calls `load` when the returned ref's element comes within `margin` of the screen,
 * while `active`. `progress` (rows loaded) re-arms it, so a page that still leaves the end in view
 * loads the next one too. A hidden element (an inactive tab) never fires.
 */
export function useLoadOnReach<T extends HTMLElement>(load: () => void, active: boolean, progress: number, margin = '400px') {
  const ref = useRef<T>(null)
  const latest = useRef(load)
  latest.current = load
  useEffect(() => {
    const node = ref.current
    if (!active || !node || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(
      entries => { if (entries.some(entry => entry.isIntersecting)) latest.current() },
      { rootMargin: `0px 0px ${margin} 0px` },
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [active, progress, margin])
  return ref
}
