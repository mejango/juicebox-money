import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, create } from 'react-test-renderer'
import { expect, it } from 'vitest'
import { useQuerySeeds, type QuerySeed } from '@/hooks/useQuerySeeds'

async function seed(client: QueryClient, seeds: Promise<QuerySeed[]>) {
  const settled: boolean[] = []
  const Probe = () => { settled.push(useQuerySeeds(seeds)); return null }
  await act(async () => { create(<QueryClientProvider client={client}><Probe /></QueryClientProvider>) })
  return settled
}

it('seeds server reads without overwriting newer browser data, and waits for them', async () => {
  const client = new QueryClient()
  client.setQueryData(['newer'], 'browser', { updatedAt: 2_000 })
  const settled = await seed(client, Promise.resolve([
    { queryKey: ['fresh'], data: 'server', updatedAt: 1_000 },
    { queryKey: ['newer'], data: 'server', updatedAt: 1_000 },
  ]))
  expect(client.getQueryData(['fresh'])).toBe('server')
  expect(client.getQueryData(['newer'])).toBe('browser')
  expect(settled[0]).toBe(false)
  expect(settled.at(-1)).toBe(true)
})

it('lets the browser read on its own when the server read fails', async () => {
  expect((await seed(new QueryClient(), Promise.reject(new Error('rpc')))).at(-1)).toBe(true)
})

it("accepts a server component's thenable, whose then() returns nothing", async () => {
  const client = new QueryClient()
  const thenable = { then(resolve: (seeds: QuerySeed[]) => void) { resolve([{ queryKey: ['streamed'], data: 1, updatedAt: 1 }]) } }
  expect((await seed(client, thenable as unknown as Promise<QuerySeed[]>)).at(-1)).toBe(true)
  expect(client.getQueryData(['streamed'])).toBe(1)
})
