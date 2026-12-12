'use client'

import { useEffect } from 'react'
import { setAnalyticsPage, track } from '@/lib/analytics'

/** Names the open project's campaign for every event fired on its page, and counts the view. */
export function ProjectAnalytics({ project, flavor }: { project: string; flavor: 'revnet' | 'custom' }) {
  useEffect(() => {
    setAnalyticsPage({ project, flavor })
    track('Project View')
    return () => setAnalyticsPage(null)
  }, [project, flavor])
  return null
}
