import { NextResponse } from 'next/server'
import { livePublicReadHeaders } from '@/lib/api-cache'
import { parseChainProject } from '@/lib/api-params'
import { getParticipants, getParticipantsForRefs } from '@/lib/bendystraw'

export const dynamic = 'force-dynamic'

const MAX_REFS = 8

/** `refs=1:5,8453:9` → up to 8 unique deployments to union. Malformed entries are dropped. */
function parseRefs(value: string | null): { chainId: number; projectId: number }[] {
  if (!value) return []
  const seen = new Set<string>()
  const refs: { chainId: number; projectId: number }[] = []
  for (const entry of value.split(',')) {
    const [chainId, projectId] = entry.split(':').map(Number)
    if (
      !Number.isInteger(chainId) ||
      chainId <= 0 ||
      !Number.isInteger(projectId) ||
      projectId <= 0
    ) {
      continue
    }
    const key = `${chainId}:${projectId}`
    if (seen.has(key)) continue
    seen.add(key)
    refs.push({ chainId, projectId })
    if (refs.length >= MAX_REFS) break
  }
  return refs
}

/** Holder data for the header count and the Tokens tab: it changes with each payment, so it is live public data. */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  const suckerGroupId = searchParams.get('suckerGroupId')
  const refs = parseRefs(searchParams.get('refs'))
  const { chainId, projectId, ok } = parseChainProject(searchParams)

  try {
    // Per-chain union first: a group-keyed read silently drops every holder stamped
    // with a group id that a sucker-group extension superseded.
    if (refs.length) {
      return NextResponse.json(
        await getParticipantsForRefs(refs, suckerGroupId),
        { headers: livePublicReadHeaders },
      )
    }
    if (suckerGroupId) {
      // chainId (when sent) is only an endpoint-routing hint — testnet
      // sucker groups live on the testnet indexer.
      return NextResponse.json(
        await getParticipants({
          suckerGroupId,
          chainId: Number.isInteger(chainId) && chainId > 0 ? chainId : undefined,
        }),
        { headers: livePublicReadHeaders },
      )
    }
    if (ok) {
      return NextResponse.json(await getParticipants({ chainId, projectId }), {
        headers: livePublicReadHeaders,
      })
    }
    return NextResponse.json(
      { error: 'refs, suckerGroupId, or chainId + projectId required' },
      { status: 400 },
    )
  } catch {
    return NextResponse.json({ items: [], totalCount: 0 }, { status: 502 })
  }
}
