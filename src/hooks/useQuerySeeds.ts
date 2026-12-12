'use client'

import { useQueryClient, type QueryKey } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

/**
 * A server read handed to the browser cache: the same key and data a browser read would store.
 * Its age, not a timestamp, so the server's and browser's clocks never mix.
 */
export type QuerySeed = { queryKey: QueryKey; data: unknown; ageMs: number }

/** How long the browser's own reads wait for the server's before asking themselves. */
const SEED_WAIT_MS = 2_000

/**
 * Seeds the server's reads into the query cache, never over newer data. Returns true once they
 * landed, failed, or took longer than SEED_WAIT_MS, so the browser's own reads wait for them
 * instead of asking twice, but never wait on a slow server. A late seed still lands if it is newer.
 */
export function useQuerySeeds(seeds: Promise<QuerySeed[]> | undefined, waitMs = SEED_WAIT_MS): boolean {
  const queryClient = useQueryClient()
  const [settled, setSettled] = useState(!seeds)
  useEffect(() => {
    if (!seeds) return
    let live = true
    const settle = () => { if (live) setSettled(true) }
    const timer = setTimeout(settle, waitMs)
    // A server component's promise arrives as a thenable whose then() returns nothing: wrap it first.
    Promise.resolve(seeds)
      .then(list => {
        for (const seed of list) {
          const updatedAt = Date.now() - Math.max(0, seed.ageMs)
          const state = queryClient.getQueryState(seed.queryKey)
          if (!state?.dataUpdatedAt || state.dataUpdatedAt < updatedAt) {
            queryClient.setQueryData(seed.queryKey, seed.data, { updatedAt })
          }
        }
      })
      .catch(() => {})
      .finally(settle)
    return () => { live = false; clearTimeout(timer) }
  }, [queryClient, seeds, waitMs])
  return settled
}
