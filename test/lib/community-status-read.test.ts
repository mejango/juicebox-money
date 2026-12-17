import { describe, expect, it, vi } from 'vitest'
import type { PublicClient } from 'viem'
import { readCommunityStatus } from '@/lib/community-items-calls'

const owner = '0x00000000000000000000000000000000000000aa'
const viewer = '0x00000000000000000000000000000000000000bb'
const hook = '0x00000000000000000000000000000000000000cc'

function client(second: boolean[]) {
  const multicall = vi.fn()
    .mockResolvedValueOnce([owner, [5n, 1n, 10n, 50, []]])
    .mockResolvedValueOnce(second)
  return { multicall, readContract: vi.fn() }
}

describe('readCommunityStatus', () => {
  it('reads everything in two multicalls and maps the viewer permissions', async () => {
    const c = client([true, true, false])
    const status = await readCommunityStatus(c as unknown as PublicClient, { chainId: 1, projectId: 1, hook, viewer })
    expect(c.multicall).toHaveBeenCalledTimes(2)
    expect(c.readContract).not.toHaveBeenCalled()
    expect(c.multicall.mock.calls[1][0].contracts).toHaveLength(3)
    expect(status).toMatchObject({ owner, publisherAllowed: true, open: true, configured: true, viewerCanConfigure: true, viewerCanGrant: false })
  })

  it('skips viewer checks for the owner and for no viewer', async () => {
    const asOwner = client([false])
    const ownerStatus = await readCommunityStatus(asOwner as unknown as PublicClient, { chainId: 1, projectId: 1, hook, viewer: owner })
    expect(asOwner.multicall.mock.calls[1][0].contracts).toHaveLength(1)
    expect(ownerStatus).toMatchObject({ publisherAllowed: false, viewerCanConfigure: true, viewerCanGrant: true })

    const anon = client([true])
    const anonStatus = await readCommunityStatus(anon as unknown as PublicClient, { chainId: 1, projectId: 1, hook })
    expect(anonStatus).toMatchObject({ viewerCanConfigure: false, viewerCanGrant: false })
  })
})
