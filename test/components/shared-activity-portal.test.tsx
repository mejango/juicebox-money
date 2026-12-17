// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SharedActivity } from '@/components/SharedActivity'

const mocks = vi.hoisted(() => ({ getActivityByTx: vi.fn() }))
vi.mock('@/lib/bendystraw', () => ({ getActivityByTx: mocks.getActivityByTx }))

let hiddenHost: HTMLDivElement
let root: Root | undefined

beforeEach(() => {
  hiddenHost = document.createElement('div')
  hiddenHost.style.display = 'none'
  document.body.append(hiddenHost)
  HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) { this.setAttribute('open', '') })
  HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) { this.removeAttribute('open') })
  mocks.getActivityByTx.mockReset().mockResolvedValue([])
})

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  hiddenHost.remove()
})

describe('SharedActivity mobile portal', () => {
  it('portals its modal directly into document.body so a hidden mobile feed ancestor cannot trap showModal()', async () => {
    await act(async () => {
      root = createRoot(hiddenHost)
      root.render(
        <SharedActivity
          link={{ chainId: 1, txHash: `0x${'a'.repeat(64)}` }}
          projectId={13}
          onClose={() => {}}
          render={() => <li>Row</li>}
        />,
      )
    })
    const dialog = document.body.querySelector('dialog[open]')
    expect(dialog).toBeTruthy()
    expect(hiddenHost.contains(dialog)).toBe(false)
    expect(dialog?.parentElement).toBe(document.body)
  })
})
