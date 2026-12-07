import { createHash } from 'node:crypto'

type CachedCard = {
  body: ArrayBuffer
  headers: [string, string][]
  expiresAt: number
}

const MAX_OG_CARD_ENTRIES = 64
const OG_CARD_TTL_MS = 5 * 60_000
const cards = new Map<string, CachedCard>()
const inFlight = new Map<string, Promise<CachedCard | null>>()

export function ogCardCacheKey(
  chainId: number,
  projectId: number,
  signature: string,
): string {
  const hash = createHash('sha256').update(signature).digest('hex').slice(0, 24)
  return `${chainId}:${projectId}:${hash}`
}

function toResponse(entry: CachedCard): Response {
  return new Response(entry.body.slice(0), { status: 200, headers: entry.headers })
}

function getCached(key: string, now: number): CachedCard | null {
  const entry = cards.get(key)
  if (!entry) return null
  if (entry.expiresAt <= now) {
    cards.delete(key)
    return null
  }
  // Refresh LRU recency.
  cards.delete(key)
  cards.set(key, entry)
  return entry
}

function setCached(key: string, entry: CachedCard): void {
  cards.delete(key)
  if (cards.size >= MAX_OG_CARD_ENTRIES) {
    const oldest = cards.keys().next()
    if (!oldest.done) cards.delete(oldest.value)
  }
  cards.set(key, entry)
}

/**
 * Bounded LRU (64 entries, 5 min TTL) + single-flight PNG cache for project OG
 * cards. Identical concurrent renders share one Satori render; only HTTP 200
 * responses are retained.
 */
export async function cachedOgCard(
  key: string,
  render: () => Promise<Response>,
  now: number = Date.now(),
): Promise<Response> {
  const cached = getCached(key, now)
  if (cached) return toResponse(cached)

  const pending = inFlight.get(key)
  if (pending) {
    const shared = await pending
    if (shared) return toResponse(shared)
  }

  let fallback: Response | null = null
  const work = (async (): Promise<CachedCard | null> => {
    const response = await render()
    const body = await response.arrayBuffer()
    if (response.status !== 200) {
      fallback = new Response(body, { status: response.status, headers: response.headers })
      return null
    }
    const entry: CachedCard = {
      body: body.slice(0),
      headers: Array.from(response.headers.entries()),
      expiresAt: Date.now() + OG_CARD_TTL_MS,
    }
    setCached(key, entry)
    return entry
  })()

  inFlight.set(key, work)
  try {
    const entry = await work
    if (entry) return toResponse(entry)
    return fallback ?? new Response(null, { status: 500 })
  } finally {
    if (inFlight.get(key) === work) inFlight.delete(key)
  }
}
