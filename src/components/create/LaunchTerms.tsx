'use client'

import type { LaunchReviewSection } from '@/lib/launch-review'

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
