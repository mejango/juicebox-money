// @vitest-environment jsdom
import { createElement } from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const listeners: ((message: { type: string; data?: unknown }) => void)[] = []
  return {
    track: vi.fn(),
    connectWith: vi.fn(),
    listeners,
    walletConnect: {
      id: 'walletConnect',
      name: 'WalletConnect',
      emitter: {
        on: (_event: string, listener: (message: { type: string; data?: unknown }) => void) => listeners.push(listener),
        off: () => {},
      },
    },
  }
})

vi.mock('@/lib/analytics', () => ({ track: mocks.track }))
vi.mock('@/hooks/useWallet', () => ({
  useWallet: () => ({ connectors: [mocks.walletConnect], connectWith: mocks.connectWith }),
}))
vi.mock('@bananapus/nana-sdk-core/review/react', async original => ({ ...await original<object>(), useMobileWallet: () => 'handoff' }))
vi.mock('@/components/ui/ModalShell', () => ({
  ModalShell: ({ children }: { children: React.ReactNode }) => children,
}))
vi.mock('qrcode', () => ({ toDataURL: async () => 'data:image/png;base64,AA==' }))

it('on a phone in an app browser: says so, lists one link per wallet for the pairing, and records a failed sign-in', async () => {
  vi.stubGlobal('navigator', { ...navigator, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Mobile/15E148 Instagram 350.0' })
  const { default: SignInSheet } = await import('@/providers/SignInSheet')
  let renderer!: TestRenderer.ReactTestRenderer
  await act(async () => {
    renderer = TestRenderer.create(createElement(SignInSheet, { onClose: () => {} }))
  })
  const text = () => JSON.stringify(renderer.toJSON())
  expect(text()).toContain("Instagram")
  expect(mocks.track).toHaveBeenCalledWith('In-App Browser', { app: 'Instagram' })
  const open = renderer.root.findAll(node => node.type === 'a' && node.props.children === 'Open in browser')[0]
  expect(open.props.href).toMatch(/^x-safari-/)

  const pairing = 'wc:abc@2?relay-protocol=irn&symKey=xyz'
  await act(async () => {
    for (const listener of mocks.listeners) listener({ type: 'display_uri', data: pairing })
  })
  const links = renderer.root.findAll(node => node.type === 'a' && typeof node.props.href === 'string' && node.props.href.includes(encodeURIComponent(pairing)))
  expect(links.map(link => link.props.children)).toEqual(['Rainbow', 'MetaMask', 'Trust Wallet', 'Zerion', 'Uniswap', 'Rabby'])
  expect(renderer.root.findAll(node => node.type === 'img' && node.props.alt === 'WalletConnect pairing QR code')).toHaveLength(0)

  mocks.connectWith.mockRejectedValue({ code: 4001, message: 'User rejected the request.' })
  const row = renderer.root.findAll(node => node.type === 'button' && [node.props.children].flat().includes('WalletConnect'))[0]
  await act(async () => {
    row.props.onClick()
  })
  expect(mocks.track).toHaveBeenCalledWith('Sign In Failed', { wallet: 'WalletConnect', reason: 'rejected', app: 'Instagram' })
})
