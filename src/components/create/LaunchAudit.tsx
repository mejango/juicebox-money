'use client'

import { useState } from 'react'
import type { LaunchReviewSection } from '@/lib/launch-review'
import { chainName } from '@/lib/urn'

export type CompiledLaunch = { sections: LaunchReviewSection[]; rawJson: string; prompt: string }

const SUMMARY = 'cursor-pointer py-1.5 text-sm font-medium text-smoke-700'

/** Which chains a section of terms covers. */
function launchTermsLabel(sections: readonly LaunchReviewSection[], section: LaunchReviewSection): string {
  const chains = section.chainIds.map(chainName).join(', ')
  return sections.length === 1 && section.chainIds.length > 1 ? `Same on every chain: ${chains}` : `On ${chains}`
}

/** One section's terms as titled, bulleted groups. A line indented by two spaces nests. */
export function LaunchTerms({ section }: { section: LaunchReviewSection }) {
  return (
    <div className="space-y-3 text-sm leading-snug [overflow-wrap:anywhere]">
      {section.groups.map((group, index) => (
        <div key={index}>
          <p className="font-medium">{group.title}</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 font-normal marker:text-smoke-400">
            {group.lines.map((line, index) => (
              <li key={index} className={line.startsWith('  ') ? 'ml-5 list-[circle]' : undefined}>
                {/* Addresses and digests stay whole, set small so a line still reads as a sentence. */}
                {line.trim().split(/(0x[0-9a-fA-F]{40,})/).map((part, index) =>
                  index % 2 ? <span key={index} className="break-all font-mono text-xs">{part}</span> : part,
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  )
}

/**
 * Everything the launch encodes, for checking before it starts: each chain's full terms, the raw
 * settings they are built from, and a prompt for the user's own AI holding both. All three come
 * from one compile of the settings as they stand.
 */
export function LaunchAudit({ compiled }: { compiled: CompiledLaunch | { error: string } | null }) {
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle')
  const ready = compiled && 'sections' in compiled ? compiled : null
  const pending = compiled && 'error' in compiled ? 'Finish the launch settings to see them here.' : 'Loading…'
  return (
    <div data-launch-audit className="mt-4 rounded-xl border border-smoke-200 px-4 py-3">
      <p className="text-sm font-medium">Check every detail</p>
      <p className="mt-0.5 text-xs text-smoke-700">
        The summary above is short. These are the full terms your signature commits to.
      </p>
      <details className="mt-2">
        <summary className={SUMMARY}>Full terms</summary>
        {ready ? (
          <div data-launch-terms className="mt-2 space-y-4 text-sm leading-snug [overflow-wrap:anywhere]">
            {ready.sections.map((section, index) => (
              <div key={index} className="space-y-3">
                <p className="text-xs text-smoke-700">{launchTermsLabel(ready.sections, section)}</p>
                <LaunchTerms section={section} />
              </div>
            ))}
            <p className="text-xs text-smoke-700">Start times that are not scheduled are set when the launch starts.</p>
          </div>
        ) : (
          <p className="mt-2 text-sm text-smoke-700">{pending}</p>
        )}
      </details>
      <details>
        <summary className={SUMMARY}>Raw launch settings</summary>
        <p className="mt-1 text-xs text-smoke-700">
          What each chain&apos;s transaction is built from. Amounts are in the token&apos;s smallest unit.
          The calldata is shown when you sign.
        </p>
        <pre tabIndex={0} className="mt-2 max-h-72 overflow-auto rounded-lg bg-smoke-75 p-3 text-[11px] leading-relaxed">
          {ready ? ready.rawJson : pending}
        </pre>
      </details>
      <button
        type="button"
        className="btn-link mt-1 block min-h-[36px] text-xs"
        onClick={async () => {
          try {
            if (!ready) throw new Error('not ready')
            await navigator.clipboard.writeText(ready.prompt)
            setCopy('copied')
          } catch {
            setCopy('failed')
          }
          window.setTimeout(() => setCopy('idle'), 2200)
        }}
      >
        {copy === 'copied'
          ? 'Prompt copied — paste into your LLM'
          : copy === 'failed'
            ? 'Could not copy: finish the launch settings first'
            : '[copy launch audit prompt]'}
      </button>
    </div>
  )
}
