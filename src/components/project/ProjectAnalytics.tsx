'use client'

import { useEffect } from 'react'
import { setAnalyticsPage, track } from '@/lib/analytics'

/** Names the open project's campaign for every event fired on its page, and counts the view. */
export function ProjectAnalytics({ project, flavor }: { project: string; flavor: 'revnet' | 'custom' }) {
  useEffect(() => {
    setAnalyticsPage({ project, flavor })
    // The section a link opened, e.g. #shop; the page's default otherwise.
    track('Project View', { section: window.location.hash.slice(1).split('/')[0] || 'default' })
    return () => setAnalyticsPage(null)
  }, [project, flavor])
  return null
}
