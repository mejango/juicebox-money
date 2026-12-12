// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { useLoadOnReach } from '@/hooks/useLoadOnReach'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// One observer per arming: each reports whether the end of the list is in reach right now.
let inReach = false

function Feed({ load, active, rows }: { load: () => void; active: boolean; rows: number }) {
  return <div ref={useLoadOnReach<HTMLDivElement>(load, active, rows)} />
}

afterEach(() => { inReach = false })

it('loads when the end of the feed comes into reach, again after a page that leaves it in reach, and never while inactive', async () => {
  vi.stubGlobal('IntersectionObserver', function (report: (entries: { isIntersecting: boolean }[]) => void) {
    return { observe: () => report([{ isIntersecting: inReach }]), disconnect: () => {} }
  })
  const load = vi.fn()
  const root = createRoot(document.createElement('div'))
  await act(async () => root.render(<Feed load={load} active rows={10} />))
  expect(load).not.toHaveBeenCalled()

  inReach = true
  await act(async () => root.render(<Feed load={load} active rows={20} />))
  expect(load).toHaveBeenCalledTimes(1)
  // The next page still leaves the end in view: it loads again.
  await act(async () => root.render(<Feed load={load} active rows={30} />))
  expect(load).toHaveBeenCalledTimes(2)
  // Everything loaded, or a desktop layout: no more loading.
  await act(async () => root.render(<Feed load={load} active={false} rows={40} />))
  expect(load).toHaveBeenCalledTimes(2)
  act(() => root.unmount())
})
