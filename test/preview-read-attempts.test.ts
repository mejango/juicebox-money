import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from '@/app/api/project-og/[chainId]/[projectId]/route'
import { getPreviewPageData, getProjectPageData } from '@/lib/project-server-data'

/**
 * The share card holds a render slot while it reads, so its indexer read is
 * asked once. A page's read of the same project keeps the SDK's two retries.
 */
describe('indexer attempts with the indexer and the chain both unreachable', () => {
  const indexerCalls = () =>
    vi.mocked(fetch).mock.calls.filter(([input]) => !String(input).includes('/rpc/') && String(input).includes('graphql')).length

  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')))
  })

  it('retries on the page path', async () => {
    await expect(getProjectPageData(1, 9101)).rejects.toThrow('temporarily unavailable')
    expect(indexerCalls()).toBe(3)
  })

  it('asks once on the preview path', async () => {
    await expect(getPreviewPageData(1, 9102)).rejects.toThrow('temporarily unavailable')
    expect(indexerCalls()).toBe(1)
  })

  it('the card route asks once and keeps its uncached 503', async () => {
    const response = await GET(new NextRequest('https://juicebox.money/api/project-og/1/9103'), {
      params: Promise.resolve({ chainId: '1', projectId: '9103' }),
    })
    expect(response.status).toBe(503)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('retry-after')).toBeNull()
    expect(indexerCalls()).toBe(1)
  })
})
