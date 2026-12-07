import { NextRequest, NextResponse } from 'next/server'
import { livePublicReadHeaders } from '@/lib/api-cache'
import { getSuckerGroupProjects, searchProjects } from '@/lib/bendystraw'
import { byChainOrder } from '@/lib/chainDisplay'

const MAX_SEARCH_GROUPS = 12
const SEARCH_CACHE_TTL_MS = 15_000
const MAX_SEARCH_CACHE_ENTRIES = 500

type SearchResultItem = {
  chainId: number
  projectId: number
  name: string | null
  logoUri: string | null
  projectTagline: string | null
  ticker: string | null
  chainIds: number[]
}

const searchCache = new Map<string, { projects: SearchResultItem[]; expiresAt: number }>()
const searchInFlight = new Map<string, Promise<SearchResultItem[]>>()

function landing<T extends { chainId: number; projectId: number }>(representative: T, members: readonly T[]) {
  const { chainId, projectId } = [representative, ...members]
    .reduce((first, member) => (byChainOrder(member.chainId, first.chainId) < 0 ? member : first))
  return { chainId, projectId }
}

/**
 * Free-text project search, proxied server-side so the bendystraw endpoint and
 * query shape stay in one auditable place. Returns a trimmed payload.
 */
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams.get('q')?.trim() ?? ''
  const normalizedQ = q.replace(/^\$/, '')
  if (normalizedQ.length < 1 || q.length > 64) {
    return NextResponse.json({ projects: [] })
  }
  const cacheKey = normalizedQ.toLowerCase()
  const now = Date.now()
  const cached = searchCache.get(cacheKey)
  if (cached && cached.expiresAt > now) {
    searchCache.delete(cacheKey)
    searchCache.set(cacheKey, cached)
    return NextResponse.json(
      { projects: cached.projects },
      { headers: livePublicReadHeaders },
    )
  }
  if (cached) searchCache.delete(cacheKey)

  try {
    let work = searchInFlight.get(cacheKey)
    if (!work) {
      work = (async (): Promise<SearchResultItem[]> => {
        const all = await searchProjects(q)
        // One result per omnichain project (highest-volume member represents it).
        const byGroup = new Map<
          string,
          { representative: (typeof all)[number]; members: typeof all }
        >()
        for (const p of all) {
          const key = p.suckerGroupId ?? `${p.chainId}-${p.projectId}`
          const existing = byGroup.get(key)
          if (!existing) {
            byGroup.set(key, { representative: p, members: [p] })
          } else {
            existing.members.push(p)
            if (BigInt(p.volumeUsd) > BigInt(existing.representative.volumeUsd)) {
              existing.representative = p
            }
          }
        }
        // Bound sucker-group fan-out to the highest-volume matches.
        const rankedGroups = Array.from(byGroup.values())
          .sort((a, b) => {
            const left = BigInt(a.representative.volumeUsd || '0')
            const right = BigInt(b.representative.volumeUsd || '0')
            return right > left ? 1 : right < left ? -1 : 0
          })
          .slice(0, MAX_SEARCH_GROUPS)
        const projects = await Promise.all(
          rankedGroups.map(async group => ({
            ...group,
            members: group.representative.suckerGroupId
              ? await getSuckerGroupProjects(
                  group.representative.suckerGroupId,
                )
                  .then(members =>
                    members.map(member => ({
                      ...member,
                      searchTicker: null,
                    })),
                  )
                  .catch(() => group.members)
              : group.members,
          })),
        )
        const formatted = projects.map(({ representative: p, members }) => ({
          // One project, one landing: the first chain in display order, not whichever has the most volume today.
          ...landing(p, members),
          name: p.name,
          logoUri: p.logoUri,
          projectTagline: p.projectTagline,
          ticker:
            p.searchTicker ??
            members.find(member => member.searchTicker)?.searchTicker ??
            null,
          chainIds: Array.from(new Set(members.map(member => member.chainId))).sort(byChainOrder),
        }))
        searchCache.delete(cacheKey)
        if (searchCache.size >= MAX_SEARCH_CACHE_ENTRIES) {
          const oldest = searchCache.keys().next()
          if (!oldest.done) searchCache.delete(oldest.value)
        }
        searchCache.set(cacheKey, {
          projects: formatted,
          expiresAt: Date.now() + SEARCH_CACHE_TTL_MS,
        })
        return formatted
      })().finally(() => {
        if (searchInFlight.get(cacheKey) === work) searchInFlight.delete(cacheKey)
      })
      searchInFlight.set(cacheKey, work)
    }
    const projects = await work
    return NextResponse.json({ projects }, { headers: livePublicReadHeaders })
  } catch {
    // An indexer outage is not "no results". Returning 200 with an empty list tells the user
    // their search matched nothing, which is indistinguishable from the project not existing.
    return NextResponse.json(
      { projects: [], error: 'Search is unavailable right now.' },
      { status: 503 },
    )
  }
}
