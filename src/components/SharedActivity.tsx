'use client'

import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { getActivityByTx, type BsActivityEvent } from '@/lib/bendystraw'
import { groupSameTxEvents, projectFeedEvents } from './activity-summary'
import { ModalShell } from './ui/ModalShell'

/**
 * A shared row's link opens that row over the page, whether or not the feed has loaded it.
 * Portaled to document.body because the feed lives inside a hidden container on narrow viewports
 * when the Overview tab is active, where an in-place showModal() dialog would stay invisible
 * while making the rest of the page inert.
 * Closing drops the link from the address, so a reload shows the plain page.
 */
export function SharedActivity({ link, projectId, suckerGroupId, onClose, render }: {
  link: { chainId: number; txHash: string }
  projectId: number
  suckerGroupId?: string | null
  onClose: () => void
  render: (group: BsActivityEvent[]) => ReactNode
}) {
  const [group, setGroup] = useState<BsActivityEvent[] | null | 'failed'>(null)
  useEffect(() => {
    const controller = new AbortController()
    getActivityByTx(link.chainId, link.txHash, { projectId, suckerGroupId: suckerGroupId ?? null }, { signal: controller.signal })
      .then(events => setGroup(groupSameTxEvents(projectFeedEvents(events))[0] ?? []))
      .catch(() => { if (!controller.signal.aborted) setGroup('failed') })
    return () => controller.abort()
  }, [link.chainId, link.txHash, projectId, suckerGroupId])
  const close = () => {
    const url = new URL(window.location.href)
    url.searchParams.delete('activity')
    window.history.replaceState(window.history.state, '', url)
    onClose()
  }
  const modal = (
    <ModalShell title="Activity" onClose={close} maxWidth="max-w-xl">
      {group === null ? <p className="loading-dots text-sm text-smoke-500">Loading</p>
        : group === 'failed' ? <p className="text-sm text-crush-600">Could not load this activity. Try again later.</p>
          : group.length === 0 ? <p className="text-sm text-smoke-700">This activity isn&apos;t part of this project.</p>
            : <ul>{render(group)}</ul>}
    </ModalShell>
  )
  return typeof document === 'undefined' ? modal : createPortal(modal, document.body)
}
