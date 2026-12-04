/** Bound decoded bytes as they arrive, even when Content-Length is missing or incorrect. */
export async function readBoundedBytes(response: Response, maxBytes: number, label: string): Promise<Uint8Array<ArrayBuffer>> {
  const tooLarge = `${label} exceeds the supported ${maxBytes / (1024 * 1024)} MiB size.`
  if (Number(response.headers.get('content-length')) > maxBytes) {
    void response.body?.cancel().catch(() => {})
    throw new Error(tooLarge)
  }
  const reader = response.body?.getReader()
  if (!reader) throw new Error(`${label} has no readable body.`)
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) {
        void reader.cancel().catch(() => {})
        throw new Error(tooLarge)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}
