import { NextRequest } from 'next/server'
import { describe, expect, it, vi } from 'vitest'
import { OG_MAX_IN_FLIGHT } from '@/lib/request-limits'

const mocks = vi.hoisted(() => ({ preview: vi.fn() }))
vi.mock('@/lib/project-link-preview', () => ({ getProjectLinkPreview: mocks.preview }))
import { GET } from '@/app/api/project-og/[chainId]/[projectId]/route'

const read = (signal?: AbortSignal) =>
  GET(new NextRequest('https://juicebox.money/api/project-og/1/45', { signal }), {
    params: Promise.resolve({ chainId: '1', projectId: '45' }),
  })

/** A preview read that stays pending until the test settles it. */
function pendingRead() {
  const { promise, resolve, reject } = Promise.withResolvers<null>()
  mocks.preview.mockReturnValueOnce(promise)
  return { resolve: () => resolve(null), reject: () => reject(new Error('indexer down')) }
}

describe('project card gate', () => {
  it('sheds past the limit and admits again after completion, failure and abort', async () => {
    const caller = new AbortController()
    const held = Array.from({ length: OG_MAX_IN_FLIGHT }, (_, index) => {
      const upstream = pendingRead()
      return { upstream, response: read(index === 2 ? caller.signal : undefined) }
    })
    await vi.waitFor(() => expect(mocks.preview).toHaveBeenCalledTimes(OG_MAX_IN_FLIGHT))

    const shed = await read()
    expect(shed.status).toBe(503)
    expect(shed.headers.get('retry-after')).toBe('5')
    expect(mocks.preview).toHaveBeenCalledTimes(OG_MAX_IN_FLIGHT)

    // Completion frees a slot.
    held[0].upstream.resolve()
    expect((await held[0].response).status).toBe(404)
    mocks.preview.mockResolvedValueOnce(null)
    expect((await read()).status).toBe(404)

    // So does a failed read.
    held[1].upstream.reject()
    expect((await held[1].response).status).toBe(503)
    mocks.preview.mockResolvedValueOnce(null)
    expect((await read()).status).toBe(404)

    // So does a client that goes away while its read is still pending.
    caller.abort()
    const aborted = await held[2].response
    expect(aborted.status).toBe(503)
    expect(aborted.headers.get('retry-after')).toBe('5')
    mocks.preview.mockResolvedValueOnce(null)
    expect((await read()).status).toBe(404)

    // Five are still held, so three more fit and the next is shed.
    const more = [pendingRead(), pendingRead(), pendingRead()]
    const moreResponses = more.map(() => read())
    await vi.waitFor(() => expect(mocks.preview).toHaveBeenCalledTimes(OG_MAX_IN_FLIGHT + 6))
    expect((await read()).status).toBe(503)

    for (const { upstream } of held.slice(3)) upstream.resolve()
    for (const upstream of more) upstream.resolve()
    await Promise.all([...held.slice(3).map(entry => entry.response), ...moreResponses])
  })
})
