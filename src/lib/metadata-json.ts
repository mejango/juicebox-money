import { readBoundedBytes } from './bounded-bytes'

/** Match Juicebox Center's JSON pin limit so every supported upload remains readable. */
export const MAX_METADATA_BYTES = 2 * 1024 * 1024

/** Read the original stream, aborting it on failure rather than leaving a cache clone running. */
export async function fetchMetadataJson(url: string, init: RequestInit = {}): Promise<unknown> {
  const controller = new AbortController()
  const signal = init.signal
    ? AbortSignal.any([controller.signal, init.signal])
    : controller.signal
  try {
    const response = await fetch(url, { ...init, cache: 'no-store', signal })
    if (!response.ok) throw new Error(`Metadata request failed (${response.status}).`)
    return await readMetadataJson(response)
  } catch (error) {
    controller.abort()
    throw error
  }
}

export async function readMetadataJson(response: Response): Promise<unknown> {
  const bytes = await readBoundedBytes(response, MAX_METADATA_BYTES, 'Metadata')
  return JSON.parse(new TextDecoder().decode(bytes)) as unknown
}
