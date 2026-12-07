'use server'

import { invalidateProjectDisplay } from '@/lib/project-server-data'

const REFRESH_COOLDOWN_MS = 10_000
const MAX_COOLDOWN_KEYS = 1_000
const recentRefreshes = new Map<string, number>()

/** Public display refresh only; this action never changes project or wallet state. */
export async function refreshProjectDisplay(chainId: number, projectId: number, suckerGroupId?: string | null): Promise<void> {
  if (!Number.isSafeInteger(chainId) || chainId <= 0 ||
      !Number.isSafeInteger(projectId) || projectId <= 0) {
    throw new Error('Invalid project identity')
  }
  if (suckerGroupId != null && (typeof suckerGroupId !== 'string' || !suckerGroupId || suckerGroupId.length > 256)) {
    throw new Error('Invalid project group')
  }
  const key = `${chainId}:${projectId}:${suckerGroupId ?? ''}`
  const now = Date.now()
  const last = recentRefreshes.get(key)
  if (last !== undefined && now - last < REFRESH_COOLDOWN_MS) return
  recentRefreshes.delete(key)
  if (recentRefreshes.size >= MAX_COOLDOWN_KEYS) {
    const oldest = recentRefreshes.keys().next()
    if (!oldest.done) recentRefreshes.delete(oldest.value)
  }
  recentRefreshes.set(key, now)
  await invalidateProjectDisplay(chainId, projectId, suckerGroupId)
}
