// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const track = vi.hoisted(() => vi.fn())
vi.mock('@/lib/analytics', () => ({ track }))

import { ProjectShareLink } from '@/components/project/CopyProjectAuditPrompt'

let root: Root
let host: HTMLDivElement

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root.render(<ProjectShareLink path="/base:3" version={Promise.resolve('7')} />))
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  track.mockReset()
  vi.unstubAllGlobals()
})

async function tap(clipboard: unknown) {
  vi.stubGlobal('navigator', { clipboard })
  await act(async () => host.querySelector('button')!.click())
  return host.querySelector('button')!.textContent
}

it('copies the versioned link and says so', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined)
  expect(await tap({ writeText })).toBe('Copied')
  expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/base:3?v=7`)
  expect(track).toHaveBeenCalledWith('Share Link Copied')
})

it.each([
  ['refuses the copy', { writeText: vi.fn().mockRejectedValue(new Error('denied')) }],
  ['has no clipboard', undefined],
])('says the copy failed when the browser %s', async (_, clipboard) => {
  expect(await tap(clipboard)).toBe("Couldn't copy")
  expect(track).not.toHaveBeenCalled()
})
