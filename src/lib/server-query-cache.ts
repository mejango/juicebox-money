import type { QueryClient } from '@tanstack/query-core'

const MAX_SERVER_QUERY_ENTRIES = 2_000

/** Evict the stalest entries when a server-side QueryClient exceeds its bound. */
export function trimServerQueryCache(
  client: QueryClient,
  maxEntries = MAX_SERVER_QUERY_ENTRIES,
): void {
  const queryCache = client.getQueryCache()
  const all = queryCache.getAll()
  if (all.length <= maxEntries) return
  const excess = all.length - maxEntries
  const sorted = [...all].sort(
    (a, b) => a.state.dataUpdatedAt - b.state.dataUpdatedAt,
  )
  for (let i = 0; i < excess; i++) {
    queryCache.remove(sorted[i])
  }
}
