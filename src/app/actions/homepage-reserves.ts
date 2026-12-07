'use server'

import { revalidatePath } from 'next/cache'

const REFRESH_COOLDOWN_MS = 10_000
let lastRefreshAt = 0

/** Retry public homepage reads, including a cached unavailable panel. */
export async function refreshHomepageReserves(): Promise<void> {
  const now = Date.now()
  if (lastRefreshAt > 0 && now - lastRefreshAt < REFRESH_COOLDOWN_MS) return
  revalidatePath('/')
  lastRefreshAt = now
}
