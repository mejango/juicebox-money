// @vitest-environment jsdom
import '../dialog-shim'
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
  const strip = host.querySelector<HTMLUListElement>('ul[aria-label="Items received"]')!
  expect(strip.tabIndex).toBe(0)
  expect(strip.querySelectorAll('li')).toHaveLength(6)
  expect(strip.lastElementChild?.textContent).toBe('6 × Tier 6')
  await act(async () => button('Share payment').click())
  const sharedStrip = document.querySelector('dialog ul[tabindex="0"]')!
  expect(sharedStrip.textContent).toBe(strip.textContent)
  expect(document.querySelector('details')).toBeNull()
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

function button(label: string, scope: ParentNode = document) {
  return [...scope.querySelectorAll('button')].find(node => node.textContent === label)!
}

it('previews a confirmed purchase, copies the exact post and shares only on the chosen action', async () => {
  const txHash = `0x${'1'.repeat(64)}` as const
  const url = `https://basescan.org/tx/${txHash}`
  const text = 'Just paid Banny Network 0.01 ETH and got a Work Station on Juicebox 🧃'
  const share = vi.fn().mockResolvedValue(undefined)
  const writeText = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', { share, clipboard: { writeText } })
  root = createRoot(host)
  await act(async () => root.render(<ProjectPaymentReceipt projectName="Banny Network" chainId={8453} paidAmount="0.01 ETH"
    items={[{ tierId: 5, name: 'Work Station', quantity: 1, image: '/item.svg' }]} txHash={txHash} onDone={() => {}} />))
  const opener = button('Share payment')
  opener.focus()
  await act(async () => opener.click())
  const dialog = document.querySelector('dialog[open]')!
  expect(dialog.querySelector('blockquote')?.textContent).toBe(text)
  expect(dialog.querySelector('a')?.href).toBe(url)
  expect(dialog.querySelector('figcaption')?.textContent).toBe('Work Station')
  expect(share).not.toHaveBeenCalled()
  expect(writeText).not.toHaveBeenCalled()
  await act(async () => button('Share…', dialog).click())
  expect(share).toHaveBeenCalledWith(expect.objectContaining({ text, url }))
  share.mockRejectedValueOnce(new DOMException('Cancelled', 'AbortError'))
  await act(async () => button('Share…', dialog).click())
  expect(writeText).not.toHaveBeenCalled()
  await act(async () => button('Copy post', dialog).click())
  expect(writeText).toHaveBeenCalledWith(`${text}\n${url}`)
  expect(dialog.textContent).toContain('Copied to clipboard')
  writeText.mockRejectedValueOnce(new Error('Clipboard disabled'))
  await act(async () => button('Copy post', dialog).click())
  expect(dialog.querySelector('textarea')?.value).toBe(`${text}\n${url}`)
  // Same native cancel event that Escape dispatches in the browser.
  await act(async () => dialog.dispatchEvent(new Event('cancel', { cancelable: true })))
  expect(document.querySelector('dialog')).toBeNull()
  expect(document.activeElement).toBe(opener)
})

it.each([
  { items: [], expected: 'Just paid Banny on Juicebox 🧃' },
  { items: [{ tierId: 1, quantity: 1, name: 'Orange' }, { tierId: 4, quantity: 2, name: 'Hat' }],
    expected: 'Just paid Banny and got an Orange and 2 × Hat on Juicebox 🧃' },
  { items: [{ tierId: 1, quantity: 1, name: 'Work Station' }], beneficiary: '0x1111111111111111111111111111111111111111' as const,
    expected: 'Just paid Banny and gifted a Work Station on Juicebox 🧃' },
  { items: [], received: '1.1 USDC', expected: 'Just paid Banny on Juicebox 🧃. The project received 1.1 USDC.' },
])('previews the verified receipt facts: $expected', async ({ items, beneficiary, received, expected }) => {
  root = createRoot(host)
  await act(async () => root.render(<ProjectPaymentReceipt projectName="Banny" chainId={8453} items={items}
    beneficiary={beneficiary} projectReceivedAmount={received} txHash={`0x${'2'.repeat(64)}`} onDone={() => {}} />))
  await act(async () => button('Share payment').click())
  expect(document.querySelector('dialog blockquote')?.textContent).toBe(expected)
  expect(button('Share…')).toBeUndefined()
  expect(button('Copy post')).toBeTruthy()
})
