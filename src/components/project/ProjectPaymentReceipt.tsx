'use client'

import Image from 'next/image'
import logoIcon from '@/assets/brand/logo-icon.svg'
import { useEffect, useRef, useState } from 'react'
import type { Address, Hex } from 'viem'
import { PurchasedItemArtwork, type PurchasedItem } from '@/components/project/PurchasedItemArtwork'
import { createPortal } from 'react-dom'
import { ShareActions } from '@/components/ShareActions'
import { ModalShell } from '@/components/ui/ModalShell'
import { AddressLink } from '@/components/ui/AddressLink'
import { explorerTxUrl } from '@/lib/chainDisplay'
import { chainName } from '@/lib/urn'

export type ProjectPaymentReceiptProps = {
  projectName: string
  chainId: number
  paidAmount?: string
  projectReceivedAmount?: string
  items?: readonly PurchasedItem[]
  tokens?: string
  credits?: string
  /** Included only when the recipient differs from the payer. */
  beneficiary?: Address
  txHash?: Hex
  onDone: () => void
  /** What happened, for a signal or an add to balance: a payment says "Payment confirmed". */
  kind?: 'pay' | 'signal' | 'addbalance'
}

function ReceiptAmount({ value }: { value: string }) {
  const [expanded, setExpanded] = useState(false)
  // Keep the leading significant fraction even for tiny amounts. The ellipsis denotes omitted digits.
  const compact = value.replace(/^(\d+\.0*[1-9]\d{3})\d{3,}(?= )/, '$1…')
  if (compact === value) return <>{value}</>
  return (
    <button type="button" aria-expanded={expanded} aria-label={expanded ? 'Collapse exact amount' : `Show exact amount, ${value}`}
      title={value} onClick={() => setExpanded(!expanded)}
      className="min-h-11 max-w-full cursor-pointer wrap-anywhere text-left underline decoration-dotted decoration-smoke-300 underline-offset-4">
      {expanded ? value : compact}
    </button>
  )
}

function purchasedItem({ name, quantity }: PurchasedItem) {
  if (quantity > 1) return `${quantity} × ${name}`
  if (/^(a|an|the)\s/i.test(name)) return name
  const initialism = /^[A-Z]{2,}\b/.test(name)
  const takesAn = initialism ? /^[AEFHILMNORSX]/.test(name) : /^(?:[aeiou]|hour|honest)/i.test(name) && !/^(?:uni[bcdfklmnrst]|use|user|euro|one\b)/i.test(name)
  return `${takesAn ? 'an' : 'a'} ${name}`
}

/** Displays the confirmed payment and the outcomes its receipt proves. */
export function ProjectPaymentReceipt({
  projectName, chainId, paidAmount, projectReceivedAmount, items = [], tokens, credits, beneficiary, txHash, onDone, kind = 'pay',
}: ProjectPaymentReceiptProps) {
  const [sharing, setSharing] = useState(false)
  const opener = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)
  useEffect(() => {
    if (sharing) restoreFocus.current = true
    else if (restoreFocus.current) {
      opener.current?.focus({ preventScroll: true })
      restoreFocus.current = false
    }
  }, [sharing])
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (document.activeElement === document.body) heading.current?.focus({ preventScroll: true })
  }, [])
  const amount = projectReceivedAmount ?? paidAmount
  const url = txHash && explorerTxUrl(chainId, txHash)
  const purchase = new Intl.ListFormat('en').format(items.map(purchasedItem))
  const outcome = purchase ? (beneficiary ? ` and gifted ${purchase}` : ` and got ${purchase}`) : ''
  const post = kind === 'signal'
    ? `Just signaled support for ${projectName} on Juicebox 🧃`
    : `Just ${kind === 'addbalance' ? 'added to' : 'paid'} ${projectName}${paidAmount ? ` ${paidAmount}` : ''}${outcome} on Juicebox 🧃${projectReceivedAmount ? `. The project received ${projectReceivedAmount}.` : ''}`
  const artwork = items.length > 0 ? <PurchasedItemArtwork items={items} /> : null
  const transaction = url && <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center text-xs text-smoke-700 underline decoration-smoke-300 underline-offset-4 hover:text-ink">View transaction</a>
  return (
    <section aria-label="Payment receipt" className="min-w-0 text-left">
      <p role="status" className="flex items-center gap-2 text-sm font-medium text-smoke-700">
        <Image src={logoIcon} alt="" width={20} height={26} className="h-auto w-5 shrink-0" />
        {kind === 'signal' ? 'Signal sent' : kind === 'addbalance' ? 'Added to the balance' : 'Payment confirmed'}
      </p>
      <h2 ref={heading} tabIndex={-1} className="mt-5">
        <span className="block text-sm text-smoke-700">You supported </span>
        <span className="mt-1 block wrap-anywhere font-agrandir text-3xl font-medium leading-tight text-ink">{projectName}</span>
      </h2>
      <p className="mt-2 wrap-anywhere text-sm text-smoke-700">
        {amount ? <>{projectReceivedAmount ? 'Project received ' : ''}<strong className="font-medium text-ink"><ReceiptAmount value={amount} /></strong>{projectReceivedAmount ? ' on ' : kind === 'addbalance' ? ' added on ' : ' paid on '}</> : 'On '}{chainName(chainId)}
      </p>
      {beneficiary ? <p className="mt-2 text-sm text-smoke-700">Beneficiary <AddressLink address={beneficiary} /></p> : null}
      {artwork}
      {tokens || credits ? (
        <dl className="mt-5 space-y-2 border-t border-smoke-200 pt-3 text-sm">
          {tokens ? <div className="flex flex-wrap items-baseline justify-between gap-x-3"><dt className="text-smoke-700">Tokens received</dt><dd className="min-w-0 wrap-anywhere font-medium text-bluebs-700"><ReceiptAmount value={tokens} /></dd></div> : null}
          {credits ? <div className="flex flex-wrap items-baseline justify-between gap-x-3"><dt className="text-smoke-700">Shop credits earned</dt><dd className="min-w-0 wrap-anywhere font-medium text-ink"><ReceiptAmount value={credits} /></dd></div> : null}
        </dl>
      ) : null}
      <div className="mt-6 flex flex-col items-end gap-2">
        {transaction}
        <div className="flex items-center gap-3">
          <button type="button" className="btn-primary min-h-11 px-5 text-sm" onClick={onDone}>Done</button>
          {url ? <button ref={opener} type="button" className="btn-secondary min-h-11 px-4 text-sm" onClick={() => setSharing(true)}>Share</button> : null}
        </div>
      </div>
      {sharing && url ? createPortal(
        <ModalShell title="Share payment" onClose={() => setSharing(false)} maxWidth="max-w-lg"
          footer={<ShareActions mode="payment" title={`Payment to ${projectName}`} text={post} url={url} />}>
          <div className="text-left">
            <blockquote className="wrap-anywhere text-base leading-relaxed text-ink">{post}</blockquote>
            {transaction}
          </div>
          {artwork}
        </ModalShell>, document.body,
      ) : null}
    </section>
  )
}
