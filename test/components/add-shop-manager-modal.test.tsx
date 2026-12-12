import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, create, type ReactTestInstance } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'

vi.mock('@/providers/Providers', () => ({ wagmiConfig: {}, SUPPORTED_CHAINS: [] }))
vi.mock('@/hooks/useWallet', () => ({
  useWallet: () => ({ address: '0x1111111111111111111111111111111111111111', isConnected: true, openSignIn: vi.fn() }),
}))
vi.mock('@/lib/authority', async original => ({
  ...await original<typeof import('@/lib/authority')>(),
  clientFor: () => ({ readContract: () => new Promise(() => {}) }),
}))
vi.mock('@/lib/sucker-group', async original => ({
  ...await original<typeof import('@/lib/sucker-group')>(),
  useLinkedDeployments: <T,>(_home: unknown, items: T[]) => ({ deployments: items, line: null }),
}))
vi.mock('@/components/project/SafeBatchProvider', () => ({ useSafeBatch: () => null }))
vi.mock('@/components/ui/ModalShell', () => ({
  ModalShell: ({ title, subtitle, children }: { title: ReactNode; subtitle?: ReactNode; children: ReactNode }) => (
    <div role="dialog"><h2>{title}</h2><p>{subtitle}</p>{children}</div>
  ),
}))

import { AddShopManagerModal } from '@/components/project/AuthorityOverview'

const text = (node: ReactTestInstance): string =>
  node.children.map(child => typeof child === 'string' ? child : text(child)).join('')

it('opens the shop operator editor in a pop-over, titled by the pop-over alone', async () => {
  let renderer!: ReturnType<typeof create>
  await act(async () => {
    renderer = create(
      <QueryClientProvider client={new QueryClient()}>
        <AddShopManagerModal home={[1, 4]} deployments={[{ chainId: 1, projectId: 4, indexedAuthority: null }]} onClose={vi.fn()} />
      </QueryClientProvider>,
    )
  })
  const root = renderer.root
  expect(text(root.findByType('h2'))).toBe('Add shop manager')
  expect(root.findAll(node => node.type === 'button' && text(node) === 'Add operator')).toHaveLength(1)
  // The editor's own title row and Cancel are hidden: the pop-over's close does that job.
  const titleRow = root.find(node => node.type === 'div' && node.props.className === 'hidden')
  expect(text(titleRow)).toContain('Add shop operator')
})
