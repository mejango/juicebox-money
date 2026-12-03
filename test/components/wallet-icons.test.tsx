// @vitest-environment jsdom
import { createElement } from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'

// A wallet announces its own icon, so the page cannot trust it. Only an inline
// image may be drawn: any other URL would tell its host that this page was opened.
const RABBY_ICON = 'data:image/svg+xml;base64,PHN2Zy8+'
const HOSTILE = {
  Sneaky: 'https://tracker.example/icon.png',
  Script: 'data:text/html;base64,PHNjcmlwdD48L3NjcmlwdD4=',
  Js: 'javascript:alert(1)',
  Plain: undefined,
}

const mocks = vi.hoisted(() => ({
  connectors: [] as { id: string; name: string; icon?: string }[],
}))

vi.mock('@/hooks/useWallet', () => ({
  useWallet: () => ({
    connectors: mocks.connectors,
    connectWith: vi.fn(),
  }),
}))
vi.mock('@bananapus/nana-sdk-core/review/react', async original => ({ ...await original<object>(), useMobileWallet: () => null }))

vi.mock('@/components/ui/ModalShell', () => ({
  ModalShell: ({ children }: { children: React.ReactNode }) => children,
}))
vi.mock('@/components/ViewAsForm', () => ({ ViewAsForm: () => null }))

const { default: SignInSheet } = await import('@/providers/SignInSheet')
const sheet = () => createElement(SignInSheet, { onClose: () => {} })

describe('the wallet rows of the sign-in sheet', () => {
    it('draw an inline image icon, and nothing a wallet could point at a remote host', async () => {
      mocks.connectors = [
        { id: 'io.rabby', name: 'Rabby', icon: RABBY_ICON },
        ...Object.entries(HOSTILE).map(([label, icon]) => ({
          id: label.toLowerCase(),
          name: label,
          icon,
        })),
      ]
      let renderer!: TestRenderer.ReactTestRenderer
      await act(async () => {
        renderer = TestRenderer.create(sheet())
      })
      const tile = (label: string) =>
        renderer.root.findAll(
          node => node.type === 'button' && [node.props.children].flat().includes(label),
        )[0]

      expect(
        tile('Rabby')
          .findAllByType('img')
          .map(img => img.props.src),
      ).toEqual([RABBY_ICON])
      for (const label of Object.keys(HOSTILE)) {
        expect(tile(label).findAllByType('img'), label).toHaveLength(0)
        expect(tile(label).findAllByType('svg'), label).toHaveLength(1)
      }
      const markup = JSON.stringify(renderer.toJSON())
      expect(markup).not.toContain('tracker.example')
      expect(markup).not.toContain('javascript:')
      expect(markup).not.toContain('text/html')
    })

    // An icon is drawn when it starts with one of these image types and then `;` or `,`, whatever the case. Nothing else is.
    const iconTile = async (icon: string) => {
      mocks.connectors = [{ id: 'probe', name: 'Probe', icon }]
      let renderer!: TestRenderer.ReactTestRenderer
      await act(async () => {
        renderer = TestRenderer.create(sheet())
      })
      return renderer.root.findAll(
        node => node.type === 'button' && [node.props.children].flat().includes('Probe'),
      )[0]
    }

    it.each([
      ['a PNG', 'data:image/png;base64,iVBORw0KGgo='],
      ['a WebP', 'data:image/webp;base64,UklGRg=='],
      ['a JPEG', 'data:image/jpeg;base64,/9j/4AAQ'],
      ['a GIF', 'data:image/gif;base64,R0lGODlh'],
      [
        'a scheme and image type in capitals',
        'DATA:IMAGE/PNG;base64,iVBORw0KGgo=',
      ],
    ])('draws %s', async (_label, icon) => {
      const tile = await iconTile(icon)

      expect(tile.findAllByType('img').map(img => img.props.src)).toEqual([icon])
    })

    it.each([
      ['image/jpg, which the list spells jpeg', 'data:image/jpg;base64,/9j/4AAQ'],
      ['an image type the list leaves out', 'data:image/x-icon;base64,AAABAA=='],
      ['an SVG type with no payload after it', 'data:image/svg+xml'],
    ])('draws the generic mark for %s', async (_label, icon) => {
      const tile = await iconTile(icon)

      expect(tile.findAllByType('img')).toHaveLength(0)
      expect(tile.findAllByType('svg')).toHaveLength(1)
    })
})
