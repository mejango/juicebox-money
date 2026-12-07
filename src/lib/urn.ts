import type { JBChainId } from '@bananapus/nana-sdk-core'
import {
  displayChainId,
  displayChainName,
  displayChainSlug,
} from './chainDisplay'

/**
 * Parse a `<chainSlug>:<projectId>` URN (e.g. `eth:1`). V6-only site: no
 * version segment — bare URNs ARE v6.
 */
export function parseUrn(
  urn: string,
): { chainId: JBChainId; projectId: number } | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(urn)
  } catch {
    // Typed or linked text with a stray `%` is not a URN, and must not throw.
    return null
  }
  const [slug, id] = decoded.split(':')
  const chainId = displayChainId(slug?.trim())
  const projectId = Number(id)
  if (chainId === null || !Number.isInteger(projectId) || projectId <= 0) {
    return null
  }
  return { chainId: chainId as JBChainId, projectId }
}

export function toUrn(chainId: number, projectId: number): string {
  return `${displayChainSlug(chainId) ?? chainId}:${projectId}`
}

export function chainName(chainId: number): string {
  return displayChainName(chainId)
}

const LEGACY_SITE = 'https://old.juicebox.money'
const LEGACY_CHECK_TIMEOUT_MS = 3_000
const LEGACY_CACHE_MAX_ENTRIES = 1_000
const LEGACY_HIT_TTL_MS = 5 * 60_000
const LEGACY_MISS_TTL_MS = 60_000

const legacyPageCache = new Map<string, { exists: boolean; expiresAt: number }>()
const legacyPageInFlight = new Map<string, Promise<boolean>>()

function setLegacyCache(href: string, exists: boolean): void {
  legacyPageCache.delete(href)
  if (legacyPageCache.size >= LEGACY_CACHE_MAX_ENTRIES) {
    const oldest = legacyPageCache.keys().next()
    if (!oldest.done) legacyPageCache.delete(oldest.value)
  }
  legacyPageCache.set(href, {
    exists,
    expiresAt: Date.now() + (exists ? LEGACY_HIT_TTL_MS : LEGACY_MISS_TTL_MS),
  })
}

/**
 * Rebuild a request path on the legacy site with each segment decoded once and
 * re-normalized. The legacy app matches literal characters — its `/@handle`
 * route 404s when handed `/%40handle` — while `encodeURI` keeps the result a
 * valid Location header (spaces, non-ASCII) without touching `@` or `:`.
 */
export function legacyHref(pathname: string, search = ''): string {
  const path = pathname
    .split('/')
    .map(segment => {
      try {
        return decodeURIComponent(segment)
      } catch {
        return segment
      }
    })
    .join('/')
  return `${LEGACY_SITE}${encodeURI(path)}${search}`
}

/**
 * Whether the legacy site really serves this page. Only a confirmed page is
 * worth leaving for: its 404 is bare and has no way back, and an outage there
 * has nothing to offer either. The check reads the matched route as well as the
 * status because a miss under `/@` answers 200 from its 404 page.
 *
 * Bounded LRU + single-flight coalescing keeps crawler storms on unknown paths
 * from fanning out unbounded HEAD requests to the legacy origin. Transient
 * network failures are not cached so an outage recovers immediately.
 */
export async function legacyPageExists(href: string): Promise<boolean> {
  const now = Date.now()
  const cached = legacyPageCache.get(href)
  if (cached) {
    if (cached.expiresAt > now) {
      legacyPageCache.delete(href)
      legacyPageCache.set(href, cached)
      return cached.exists
    }
    legacyPageCache.delete(href)
  }

  const pending = legacyPageInFlight.get(href)
  if (pending) return pending

  const check = (async (): Promise<boolean> => {
    try {
      const response = await fetch(href, {
        method: 'HEAD',
        signal: AbortSignal.timeout(LEGACY_CHECK_TIMEOUT_MS),
      })
      const exists =
        response.ok && !response.headers.get('x-matched-path')?.endsWith('/404')
      // Cache confirmed answers (2xx/404) but leave 5xx outages retryable.
      if (response.status < 500) setLegacyCache(href, exists)
      return exists
    } catch {
      return false
    }
  })().finally(() => {
    if (legacyPageInFlight.get(href) === check) legacyPageInFlight.delete(href)
  })

  legacyPageInFlight.set(href, check)
  return check
}

/**
 * Where a project on a prior protocol version lives, now that this app holds the
 * apex domain and V1–V5 serve from old.juicebox.money.
 *
 * That app's route shapes are not uniform, and guessing one uniformly lands on its
 * 404 rather than the project:
 *   V4/V5  `/v5/eth:1`  — chain-scoped, and its slugs match ours (eth/op/base/arb)
 *   V2/V3  `/v2/p/1`    — mainnet-only ids, both versions served under /v2
 *   V1     `/p/<handle>` — handle-keyed, and no caller here holds the handle
 *
 * The indexer this app reads carries versions 4 and up, so the older branches are
 * a guard against a link that would 404, not a live path.
 */
export function legacyProjectHref(
  chainId: number,
  projectId: number,
  version: number,
): string {
  if (version >= 4) {
    return `${LEGACY_SITE}/v${version}/${toUrn(chainId, projectId)}`
  }
  if (version >= 2) return `${LEGACY_SITE}/v2/p/${projectId}`
  return LEGACY_SITE
}
