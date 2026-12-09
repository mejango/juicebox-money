import createDOMPurify from 'dompurify'
import { marked } from 'marked'

import { appIpfsUrl } from '@/lib/format'

const ALLOWED_TAGS = [
  'a',
  'b',
  'blockquote',
  'br',
  'code',
  'em',
  'h1',
  'h2',
  'h3',
  'h4',
  'i',
  'img',
  'li',
  'ol',
  'p',
  'pre',
  's',
  'strong',
  'u',
  'ul',
]

const MAX_CONTENT_LENGTH = 50_000
const SAFE_LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])

function safeExternalHref(value: string): boolean {
  try {
    return SAFE_LINK_PROTOCOLS.has(new URL(value).protocol)
  } catch {
    return false
  }
}

/**
 * Image sources are restricted to absolute https: URLs and ipfs: URIs; the
 * latter resolve through the same app gateway project logos use. Everything
 * else (data:, http:, relative paths) is rejected.
 */
function resolveImageSrc(value: string): string | null {
  if (/^ipfs:\/\//i.test(value)) return appIpfsUrl(value)
  try {
    return new URL(value).protocol === 'https:' ? value : null
  } catch {
    return null
  }
}

function unwrap(element: Element) {
  element.replaceWith(...element.childNodes)
}

/**
 * `**bold **` with a space inside a mark is not bold in markdown, and reads as a broken preview.
 * Where a paragraph has exactly one pair of marks, the inner spaces move outside it.
 * ponytail: one pair per paragraph only, so no pairing has to be guessed.
 */
export function tightenBoldMarks(value: string): string {
  return value
    .split(/(\n{2,})/)
    .map(block =>
      block.split('**').length === 3 && !block.includes('`')
        ? block.replace(/\*\*(\s*)([\s\S]*?)(\s*)\*\*/, (_all, before, text, after) => (text ? `${before}**${text}**${after}` : _all))
        : block,
    )
    .join('')
}

/**
 * Render author-controlled project metadata as markdown, then sanitize it in
 * a real browser DOM. Legacy descriptions stored as HTML still work: marked
 * passes raw HTML blocks through, and the sanitizer gates every tag either
 * way.
 *
 * The policy is shared with the other V6 webclients. The allowlist
 * deliberately excludes embedded content, styles,
 * forms, SVG/MathML, IDs, and all data/ARIA/event attributes. Links must be
 * absolute HTTP(S) or mailto URLs; safe links always open outside the app
 * without receiving an opener or referrer. Images are allowed, but only from
 * https: or ipfs: sources (see resolveImageSrc).
 */
export function sanitizeRichContent(value: string): string {
  if (typeof window === 'undefined') return ''
  const html = marked.parse(tightenBoldMarks(value.slice(0, MAX_CONTENT_LENGTH)), {
    async: false,
    breaks: true,
  })
  const purifier = createDOMPurify(window)
  const fragment = purifier.sanitize(html, {
    ALLOWED_TAGS,
    ALLOWED_ATTR: ['alt', 'href', 'src', 'title'],
    ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|ipfs:)/i,
    ALLOW_ARIA_ATTR: false,
    ALLOW_DATA_ATTR: false,
    FORBID_TAGS: [
      'audio',
      'button',
      'embed',
      'form',
      'iframe',
      'input',
      'math',
      'object',
      'script',
      'style',
      'svg',
      'template',
      'video',
    ],
    RETURN_DOM_FRAGMENT: true,
    SANITIZE_DOM: true,
    SANITIZE_NAMED_PROPS: true,
  })
  if (!fragment) return ''

  for (const link of fragment.querySelectorAll('a')) {
    const href = link.getAttribute('href')?.trim()
    if (!href || !safeExternalHref(href)) {
      unwrap(link)
      continue
    }
    link.setAttribute('href', href)
    link.setAttribute('target', '_blank')
    link.setAttribute('rel', 'noopener noreferrer')
  }

  for (const image of fragment.querySelectorAll('img')) {
    const src = image.getAttribute('src')?.trim()
    const resolved = src ? resolveImageSrc(src) : null
    if (!resolved) {
      image.remove()
      continue
    }
    image.setAttribute('src', resolved)
    image.setAttribute('loading', 'lazy')
    image.setAttribute('referrerpolicy', 'no-referrer')
  }

  // Legacy editors saved paragraph breaks as `<p><br></p>` spacers; they
  // would render as empty lines on top of the paragraph margin.
  for (const block of fragment.querySelectorAll('p')) {
    if (!block.textContent?.trim() && !block.querySelector('img')) block.remove()
  }

  const container = document.createElement('div')
  container.append(fragment)
  // marked terminates blocks with newlines; drop the insignificant tail.
  return container.innerHTML.trimEnd()
}
