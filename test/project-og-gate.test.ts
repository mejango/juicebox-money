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
  it('sheds past the limit and admits again after completion and failure', async () => {
    const held = Array.from({ length: OG_MAX_IN_FLIGHT }, () => {
      const upstream = pendingRead()
      return { upstream, response: read() }
    })
    await vi.waitFor(() => expect(mocks.preview).toHaveBeenCalledTimes(OG_MAX_IN_FLIGHT))

    const shed = await read()
    expect(shed.status).toBe(503)
    expect(shed.headers.get('retry-after')).toBe('5')
    expect(shed.headers.get('access-control-allow-origin')).toBe('*')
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

    // A client that has already gone is not started and takes no slot.
    const gone = new AbortController()
    gone.abort()
    const calls = mocks.preview.mock.calls.length
    expect((await read(gone.signal)).status).toBe(503)
    expect(mocks.preview.mock.calls.length).toBe(calls)

    // Six are still held, so two more fit and the next is shed.
    const more = [pendingRead(), pendingRead()]
    const moreResponses = more.map(() => read())
    await vi.waitFor(() => expect(mocks.preview).toHaveBeenCalledTimes(OG_MAX_IN_FLIGHT + 4))
    expect((await read()).status).toBe(503)

    for (const { upstream } of held.slice(2)) upstream.resolve()
    for (const upstream of more) upstream.resolve()
    await Promise.all([...held.slice(2).map(entry => entry.response), ...moreResponses])
  })
})
