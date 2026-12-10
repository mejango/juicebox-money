// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { ProjectPaymentReceipt } from '@/components/project/ProjectPaymentReceipt'

vi.mock('@/components/ui/AddressLink', () => ({ AddressLink: ({ address }: { address: string }) => <span>{address}</span> }))

const host = document.createElement('div')
document.body.append(host)
let root: ReturnType<typeof createRoot>
afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals() })

it('keeps a plain receipt compact and returns focus to the confirmation when the dialog closes', async () => {
  const done = vi.fn()
  root = createRoot(host)
  await act(async () => root.render(<ProjectPaymentReceipt projectName="Banny Network" chainId={8453}
    paidAmount="1.2 ETH" onDone={done} />))
  expect(host.textContent).toContain('You supported Banny Network')
  expect(host.textContent).toContain('1.2 ETH paid on Base')
  expect(document.activeElement).toBe(host.querySelector('h2'))
  const carton = host.querySelector('[role="status"] img')!
  expect(carton.getAttribute('width')).toBe('20')
  expect(carton.getAttribute('alt')).toBe('')
  expect(host.querySelector('figure, dl, details, a')).toBeNull()
  await act(async () => host.querySelector('button')!.click())
  expect(done).toHaveBeenCalledOnce()
})

it('preserves item names after image failure, shows every tier, and attributes the receipt to its beneficiary', async () => {
  const beneficiary = '0x1111111111111111111111111111111111111111'
  const txHash = `0x${'1'.repeat(64)}` as const
  const items = Array.from({ length: 6 }, (_, i) => ({ tierId: i + 1, quantity: i + 1, name: `Tier ${i + 1}`, image: '/item.svg' }))
  root = createRoot(host)
  await act(async () => root.render(<ProjectPaymentReceipt projectName="Shop" chainId={8453} items={items}
    tokens="7 BAN" credits="0.2 ETH" beneficiary={beneficiary} txHash={txHash} onDone={() => {}} />))
  expect(host.textContent).toContain(beneficiary)
  expect(host.textContent).toContain('Tokens received7 BAN')
  expect(host.textContent).toContain('Shop credits earned0.2 ETH')
  expect(host.querySelector('a')!.href).toBe(`https://basescan.org/tx/${txHash}`)
  const extra = host.querySelector('details')!
  expect(extra.open).toBe(false)
  await act(async () => extra.querySelector('summary')!.click())
  expect(extra.open).toBe(true)
  expect(extra.textContent).toContain('6 × Tier 6')
  const first = host.querySelector('figure')!
  await act(async () => first.querySelector('img')!.dispatchEvent(new Event('error')))
  expect(first.querySelector('img')).toBeNull()
  expect(first.textContent).toBe('Tier 1')
})

it('reveals exact receipt amounts on demand, including small credit balances', async () => {
  root = createRoot(host)
  await act(async () => root.render(<ProjectPaymentReceipt projectName="Project 13" chainId={8453}
    tokens="17.879809783858258549 TOKENS" credits="0.000614030443669543 ETH" onDone={() => {}} />))
  const values = host.querySelectorAll<HTMLButtonElement>('dd button')
  expect(values[0].textContent).toBe('17.8798… TOKENS')
  expect(values[1].textContent).toBe('0.0006140… ETH')
  await act(async () => values[1].click())
  expect(values[1].textContent).toBe('0.000614030443669543 ETH')
  expect(values[1].getAttribute('aria-expanded')).toBe('true')
})

it('shares confirmed purchases with the execution link and keeps a manually copyable post if clipboard access fails', async () => {
  const txHash = `0x${'1'.repeat(64)}` as const
  const url = `https://basescan.org/tx/${txHash}`
  const text = 'Just backed Banny with 1 ETH and scored 2 × Hat on Juicebox 🧃'
  const share = vi.fn().mockResolvedValue(undefined)
  const writeText = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', { share, clipboard: { writeText } })
  root = createRoot(host)
  await act(async () => root.render(<ProjectPaymentReceipt projectName="Banny" chainId={8453} paidAmount="1 ETH"
    items={[{ tierId: 1, name: 'Hat', quantity: 2 }]} txHash={txHash} onDone={() => {}} />))
  const button = [...host.querySelectorAll('button')].find(btn => btn.textContent === 'Share payment')!
  expect(share).not.toHaveBeenCalled()
  await act(async () => button.click())
  expect(share).toHaveBeenCalledWith(expect.objectContaining({ text, url }))
  share.mockRejectedValueOnce(new DOMException('Cancelled', 'AbortError'))
  await act(async () => button.click())
  expect(writeText).not.toHaveBeenCalled()
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  await act(async () => button.click())
  expect(writeText).toHaveBeenCalledWith(`${text}\n${url}`)
  expect(host.textContent).toContain('Copied to clipboard')
  writeText.mockRejectedValueOnce(new Error('Clipboard disabled'))
  await act(async () => button.click())
  expect(host.querySelector('textarea')?.value).toBe(`${text}\n${url}`)
})

it.each([
  { items: [], expected: 'Just backed Banny on Juicebox 🧃' },
  { items: [{ tierId: 1, quantity: 1, name: 'Work Station' }], beneficiary: '0x1111111111111111111111111111111111111111' as const,
    expected: 'Just backed Banny and sent Work Station to another wallet on Juicebox 🧃' },
])('uses receipt facts in the post: $expected', async ({ items, beneficiary, expected }) => {
  const share = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', { share })
  root = createRoot(host)
  await act(async () => root.render(<ProjectPaymentReceipt projectName="Banny" chainId={8453} items={items}
    beneficiary={beneficiary} txHash={`0x${'2'.repeat(64)}`} onDone={() => {}} />))
  const button = [...host.querySelectorAll('button')].find(btn => btn.textContent === 'Share payment')!
  await act(async () => button.click())
  expect(share).toHaveBeenCalledWith(expect.objectContaining({ text: expected }))
})
