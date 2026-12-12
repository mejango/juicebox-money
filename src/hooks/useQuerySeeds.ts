'use client'

import { useQueryClient, type QueryKey } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

/** A server read handed to the browser cache: the same key and data a browser read would store. */
export type QuerySeed = { queryKey: QueryKey; data: unknown; updatedAt: number }

/**
 * Seeds the server's reads into the query cache, never over newer data. Returns true once they
 * landed (or failed), so the browser's own reads can wait for them instead of asking twice.
 */
export function useQuerySeeds(seeds: Promise<QuerySeed[]> | undefined): boolean {
  const queryClient = useQueryClient()
  const [settled, setSettled] = useState(!seeds)
  useEffect(() => {
    if (!seeds) return
    let live = true
    // A server component's promise arrives as a thenable whose then() returns nothing: wrap it first.
    Promise.resolve(seeds)
      .then(list => {
        for (const seed of list) {
          const state = queryClient.getQueryState(seed.queryKey)
          if (!state?.dataUpdatedAt || state.dataUpdatedAt < seed.updatedAt) {
            queryClient.setQueryData(seed.queryKey, seed.data, { updatedAt: seed.updatedAt })
          }
        }
      })
      .catch(() => {})
      .finally(() => { if (live) setSettled(true) })
    return () => { live = false }
  }, [queryClient, seeds])
  return settled
}
