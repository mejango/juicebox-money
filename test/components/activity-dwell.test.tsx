// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { useDwellToScroll } from '@/components/ActivityList'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function Feed() {
  return <div><ul data-testid="feed" {...useDwellToScroll()}><li>row</li></ul><p data-testid="outside">page</p></div>
}

function touch(target: Element, type: string, x = 10, y = 10) {
  const event = new Event(type, { bubbles: true }) as Event & { touches: { clientX: number; clientY: number }[] }
  event.touches = [{ clientX: x, clientY: y }]
  target.dispatchEvent(event)
}

afterEach(() => vi.useRealTimers())

it('arms on a short hold, stays armed for the next swipe, and disarms on an outside touch or when idle', async () => {
  vi.useFakeTimers()
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(<Feed />))
  const feed = host.querySelector('[data-testid=feed]')!
  const outside = host.querySelector('[data-testid=outside]')!

  // A swipe that moves at once scrolls the page.
  act(() => { touch(feed, 'touchstart'); touch(feed, 'touchmove', 10, 40); vi.advanceTimersByTime(300); touch(feed, 'touchend') })
  expect(feed.hasAttribute('data-armed')).toBe(false)

  // A hold arms it, and the next swipe finds it still armed.
  act(() => { touch(feed, 'touchstart'); vi.advanceTimersByTime(250); touch(feed, 'touchend') })
  expect(feed.hasAttribute('data-armed')).toBe(true)
  act(() => { touch(feed, 'touchstart'); touch(feed, 'touchmove', 10, 80); touch(feed, 'touchend') })
  expect(feed.hasAttribute('data-armed')).toBe(true)

  // A touch outside hands scrolling back to the page.
  act(() => touch(outside, 'touchstart'))
  expect(feed.hasAttribute('data-armed')).toBe(false)

  // So does leaving it untouched.
  act(() => { touch(feed, 'touchstart'); vi.advanceTimersByTime(250); touch(feed, 'touchend') })
  expect(feed.hasAttribute('data-armed')).toBe(true)
  act(() => vi.advanceTimersByTime(4000))
  expect(feed.hasAttribute('data-armed')).toBe(false)
  act(() => root.unmount())
})
