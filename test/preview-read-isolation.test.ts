import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BsProject } from '@/lib/bendystraw'

const mocks = vi.hoisted(() => ({ project: vi.fn(), group: vi.fn(), chain: vi.fn(), participants: vi.fn() }))
vi.mock('@/lib/bendystraw', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/bendystraw')>()
  mocks.group.mockImplementation(actual.getSuckerGroupProjects)
  return { ...actual, getProject: mocks.project, getSuckerGroupProjects: mocks.group, getShareCardParticipants: mocks.participants }
})
vi.mock('@/lib/project-fallback', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/project-fallback')>()),
  readOnChainProject: mocks.chain,
}))
import { getCardLinkPreview, getProjectLinkPreview } from '@/lib/project-link-preview'
import {
  getPreviewPageData,
  getPreviewSiblings,
  getProjectPageData,
  getProjectSiblings,
  invalidateProjectDisplay,
} from '@/lib/project-server-data'

const row = (projectId: number, chainId = 1, suckerGroupId: string | null = null) =>
  ({ projectId, chainId, version: 6, name: `P${projectId}`, suckerGroupId, balance: '0', paymentsCount: 0 }) as unknown as BsProject

const PAGE = { policy: 'no-store' }
const PREVIEW = { policy: 'no-store', retryDelaysMs: [] }

beforeEach(() => {
  mocks.project.mockReset()
  mocks.group.mockClear()
  mocks.chain.mockReset().mockResolvedValue(null)
})

describe('the second indexer read, with the project read answered', () => {
  const groupCalls = () => vi.mocked(fetch).mock.calls.filter(([input]) => String(input).includes('graphql')).length

  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')))
  })

  it('is retried for the page', async () => {
    mocks.project.mockResolvedValue(row(9201, 1, 'group-a'))
    expect((await getProjectLinkPreview(1, 9201))?.volumeUsd).toBeNull()
    expect(mocks.group).toHaveBeenLastCalledWith('group-a', 1, PAGE)
    expect(groupCalls()).toBe(3)
  })

  it('is asked once for the card', async () => {
    mocks.project.mockResolvedValue(row(9202, 1, 'group-b'))
    expect((await getCardLinkPreview(1, 9202))?.volumeUsd).toBeNull()
    expect(mocks.group).toHaveBeenLastCalledWith('group-b', 1, PREVIEW)
    expect(groupCalls()).toBe(1)
  })
})

describe('card statistics availability', () => {
  it('keeps confirmed lifetime volume when the holder read fails', async () => {
    mocks.project.mockResolvedValue({ ...row(9241), volumeUsd: '1200' })
    mocks.participants.mockRejectedValue(new Error('unavailable'))
    const preview = await getCardLinkPreview(1, 9241)
    expect(preview).toMatchObject({ volumeUsd: '1200', holders: null })
  })

  it('skips both stats reads for explorer artwork and project identity', async () => {
    mocks.project.mockResolvedValue({ ...row(9242, 1, 'group'), volumeUsd: '1200' })
    expect(await getCardLinkPreview(1, 9242, false)).toMatchObject({ volumeUsd: null, holders: null })
    expect(mocks.participants).not.toHaveBeenCalled()
    expect(mocks.group).not.toHaveBeenCalled()
  })
})

describe('page and card reads of the same project', () => {
  it('a page in flight is not joined by a card, and does not get the card’s failure', async () => {
    const page = Promise.withResolvers<BsProject | null>()
    const card = Promise.withResolvers<BsProject | null>()
    mocks.project.mockReturnValueOnce(page.promise).mockReturnValueOnce(card.promise)
    const pageRead = getProjectPageData(1, 9301)
    const cardRead = getPreviewPageData(1, 9301)
    await vi.waitFor(() => expect(mocks.project).toHaveBeenCalledTimes(2))
    expect(mocks.project.mock.calls).toEqual([[1, 9301, PAGE], [1, 9301, PREVIEW]])
    card.reject(new Error('one attempt failed'))
    expect(await cardRead).toBeNull()
    page.resolve(row(9301))
    expect((await pageRead)?.project.name).toBe('P9301')
  })

  it('a card in flight is not joined by a page', async () => {
    const card = Promise.withResolvers<BsProject | null>()
    const page = Promise.withResolvers<BsProject | null>()
    mocks.project.mockReturnValueOnce(card.promise).mockReturnValueOnce(page.promise)
    const cardRead = getPreviewPageData(1, 9302)
    const pageRead = getProjectPageData(1, 9302)
    await vi.waitFor(() => expect(mocks.project).toHaveBeenCalledTimes(2))
    expect(mocks.project.mock.calls).toEqual([[1, 9302, PREVIEW], [1, 9302, PAGE]])
    card.reject(new Error('one attempt failed'))
    page.resolve(row(9302))
    expect(await cardRead).toBeNull()
    expect((await pageRead)?.project.name).toBe('P9302')
  })

  it('neither is served from the other’s warm entry', async () => {
    mocks.project.mockResolvedValue(row(9303))
    await getPreviewPageData(1, 9303)
    await getPreviewPageData(1, 9303)
    expect(mocks.project).toHaveBeenCalledTimes(1)
    await getProjectPageData(1, 9303)
    expect(mocks.project.mock.calls).toEqual([[1, 9303, PREVIEW], [1, 9303, PAGE]])

    mocks.project.mockClear()
    mocks.project.mockResolvedValue(row(9304))
    await getProjectPageData(1, 9304)
    await getPreviewPageData(1, 9304)
    expect(mocks.project.mock.calls).toEqual([[1, 9304, PAGE], [1, 9304, PREVIEW]])
  })
})

describe('page and card reads of the same group', () => {
  it('are separate in flight and when warm, in both orders', async () => {
    const page = Promise.withResolvers<BsProject[]>()
    const card = Promise.withResolvers<BsProject[]>()
    mocks.group.mockReturnValueOnce(page.promise).mockReturnValueOnce(card.promise)
    const pageRead = getProjectSiblings(1, 9401, 'group-c')
    const cardRead = getPreviewSiblings(1, 9401, 'group-c')
    await vi.waitFor(() => expect(mocks.group).toHaveBeenCalledTimes(2))
    expect(mocks.group.mock.calls).toEqual([['group-c', 1, PAGE], ['group-c', 1, PREVIEW]])
    card.reject(new Error('one attempt failed'))
    await expect(cardRead).rejects.toThrow('one attempt failed')
    page.resolve([row(9401, 1, 'group-c')])
    expect(await pageRead).toHaveLength(1)

    // The page's entry is warm now; the card still asks for itself, once.
    mocks.group.mockClear()
    mocks.group.mockResolvedValue([row(9401, 1, 'group-c')])
    await getPreviewSiblings(1, 9401, 'group-c')
    await getPreviewSiblings(1, 9401, 'group-c')
    expect(mocks.group.mock.calls).toEqual([['group-c', 1, PREVIEW]])

    // And the other order: a warm card entry does not serve a page.
    mocks.group.mockClear()
    await getPreviewSiblings(1, 9402, 'group-d').catch(() => null)
    await getProjectSiblings(1, 9402, 'group-d').catch(() => null)
    expect(mocks.group.mock.calls).toEqual([['group-d', 1, PREVIEW], ['group-d', 1, PAGE]])
  })
})

describe('invalidating a project', () => {
  it('evicts the card’s entries with the page’s, including a group snapshot that only contains it', async () => {
    mocks.project.mockResolvedValue(row(9501))
    mocks.group.mockResolvedValue([row(9501, 1, 'group-e'), row(77, 10, 'group-e')])
    const warm = async () => {
      await getProjectPageData(1, 9501)
      await getPreviewPageData(1, 9501)
      await getProjectSiblings(1, 9501, 'group-e')
      await getPreviewSiblings(1, 9501, 'group-e')
    }
    await warm()
    await warm()
    expect(mocks.project).toHaveBeenCalledTimes(2)
    expect(mocks.group).toHaveBeenCalledTimes(2)

    // The peer deployment, with no group ID: only the snapshots' contents name it.
    await invalidateProjectDisplay(10, 77)
    await warm()
    expect(mocks.project).toHaveBeenCalledTimes(2)
    expect(mocks.group.mock.calls.slice(2)).toEqual([['group-e', 1, PAGE], ['group-e', 1, PREVIEW]])

    await invalidateProjectDisplay(1, 9501)
    await warm()
    expect(mocks.project.mock.calls.slice(2)).toEqual([[1, 9501, PAGE], [1, 9501, PREVIEW]])
    expect(mocks.group).toHaveBeenCalledTimes(6)
  })
})
