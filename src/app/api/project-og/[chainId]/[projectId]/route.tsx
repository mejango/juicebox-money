import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ImageResponse } from 'next/og'
import type { NextRequest } from 'next/server'
import sharp from 'sharp'
import { JuicescanShareCard } from '@/lib/juicescan-share-card'
import { fitShareTitle } from '@/lib/share-title-fit'
import { readBoundedBytes } from '@/lib/bounded-bytes'
import { formatUsd18, isSafeInlineSvgMarkup, projectLogoUrl } from '@/lib/format'
import { cachedOgCard, ogCardCacheKey } from '@/lib/og-card-cache'
import { PROJECT_TOTAL_LABEL } from '@/lib/project-stats'
import { parseShopItem } from '@/lib/shop-item-link'
import { parseActivityLink } from '@/lib/activity-link'
import { getActivityPreview } from '@/lib/activity-preview.server'
import { getShopItemPreview } from '@/lib/project-server-data'
import { getCardLinkPreview } from '@/lib/project-link-preview'
import {
  createGate,
  OG_MAX_IN_FLIGHT,
  SHED_RETRY_AFTER_SECONDS,
  turnedAway,
} from '@/lib/request-limits'

// One libvips thread and no operation cache: this route runs per request.
sharp.concurrency(1)
sharp.cache(false)

export const runtime = 'nodejs'

const CARD_CACHE_HEADERS = { 'cache-control': 'public, max-age=300, s-maxage=300' }
const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex')
const LOGO_MAX_BYTES = 8 * 1024 * 1024
const LOGO_MAX_SVG_BYTES = 256_000
const LOGO_MAX_PIXELS = 4096 * 4096
const LOGO_FETCH_TIMEOUT_MS = 6_000

// Juicebox Design System 2023 (tailwind.config.mjs): bone, ink, smoke-700.
const BONE = '#FFF7E8'
const INK = '#1A1A1A'
const SMOKE = '#575344'
// Satori supports WOFF; these are the site's licensed webfonts repackaged from WOFF2.
const fonts = [
  { name: 'Agrandir', data: readFileSync(join(process.cwd(), 'public/fonts/PPAgrandir-Medium.woff')), weight: 400 as const },
  { name: 'Agrandir', data: readFileSync(join(process.cwd(), 'public/fonts/PPAgrandir-WideBold.woff')), weight: 700 as const },
]
const brandWordmark = 'data:image/svg+xml;base64,' +
  readFileSync(join(process.cwd(), 'src/assets/brand/logo-full.svg')).toString('base64')

/**
 * The logo as a 432px PNG data URI, or null. Satori only draws PNG, JPEG, GIF
 * and SVG, so a webp/avif logo (what most project logos are) rendered as a
 * blank square; a fetch it cannot complete rendered the same. Converting here
 * covers every format sharp reads and keeps the card independent of the
 * renderer's own network reach.
 */
async function logoDataUri(source: string | null, itemArtwork: boolean): Promise<string | null> {
  if (!source) return null
  try {
    let bytes: Buffer
    if (source.startsWith('data:')) {
      const comma = source.indexOf(',')
      if (comma === -1) return null
      const header = source.slice(0, comma)
      const payload = source.slice(comma + 1)
      bytes = header.endsWith(';base64')
        ? Buffer.from(payload, 'base64')
        : Buffer.from(decodeURIComponent(payload), 'utf8')
      if (bytes.length === 0 || bytes.length > LOGO_MAX_BYTES) return null
    } else {
      const response = await fetch(source, {
        signal: AbortSignal.timeout(LOGO_FETCH_TIMEOUT_MS),
        cache: 'no-store',
        redirect: 'manual',
      })
      if (!response.ok) {
        void response.body?.cancel().catch(() => {})
        return null
      }
      const body = await readBoundedBytes(response, LOGO_MAX_BYTES, 'Project logo')
      bytes = Buffer.from(body.buffer)
    }
    if (bytes[0] === 0x1f && bytes[1] === 0x8b) return null // gzip: a compressed SVG
    // PNG provenance chunks can contain an SVG thumbnail or icon before the pixel data.
    const pngInput = bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
    const svg = !pngInput && /<svg/iu.test(new TextDecoder('latin1').decode(bytes.subarray(0, 1024)))
    if (svg) {
      if (bytes.length > LOGO_MAX_SVG_BYTES) return null
      // Some collectible SVGs color paths through a stylesheet containing only class-to-hex-fill
      // rules. Validate those palettes separately, then apply the ordinary static SVG check.
      const markup = new TextDecoder().decode(bytes)
      const withoutPalettes = itemArtwork ? markup.replace(/<style>(?:\s*\.[a-z][\w-]*\s*\{\s*fill\s*:\s*#[a-f0-9]{3,8}\s*;?\s*\})+\s*<\/style>/giu, '') : markup
      if (!isSafeInlineSvgMarkup(withoutPalettes)) return null
    }
    const image = sharp(bytes, { animated: false, limitInputPixels: LOGO_MAX_PIXELS })
    // The sniff above is wider than libvips's own, and this holds if that ever changes.
    if (!svg && (await image.metadata()).format === 'svg') return null
    const png = await image
      .resize(432, 432, { fit: 'inside', withoutEnlargement: true })
      .png()
      .toBuffer()
    return `data:image/png;base64,${png.toString('base64')}`
  } catch {
    return null
  }
}

/** The approved starting headline size; fitShareTitle shrinks it only when the measured name needs more than two lines of the 600px column. */
function nameFontSize(name: string): number {
  if (name.length > 44) return 44
  if (name.length > 30) return 52
  if (name.length > 18) return 62
  return 80
}

const USD_SCALE = 10n ** 18n
const COMPACT = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })

/**
 * Lifetime volume as a short at-a-glance figure. A verified zero reads "$0";
 * an unknown or unreadable value is null and the metric is omitted, never
 * shown as a dash or a fabricated zero.
 */
function volumeFigure(raw: string | null): string | null {
  if (raw == null || !/^\d+$/u.test(raw)) return null
  const value = BigInt(raw)
  if (value === 0n) return '$0'
  // Past a million, exact digits stop being at-a-glance: compact to "$1.2M".
  if (value >= 1_000_000n * USD_SCALE) return `$${COMPACT.format(value / USD_SCALE)}`
  return formatUsd18(value, { compact: true })
}

/**
 * The holders metric: a verified count reads exactly (singular at one), a
 * bounded incomplete count reads as a "+" lower bound, and an incomplete zero
 * ("0+") says nothing, so it is omitted. Revnets call their holders owners.
 */
function holdersFigure(
  holders: { count: number; exact: boolean } | null,
  isRevnet: boolean,
): { value: string; label: string } | null {
  if (!holders || !Number.isSafeInteger(holders.count) || holders.count < 0) return null
  const { count, exact } = holders
  if (!exact && count === 0) return null
  const digits = count >= 1_000_000 ? COMPACT.format(count) : count.toLocaleString('en-US')
  const noun = isRevnet ? 'owner' : 'holder'
  return {
    value: exact ? digits : `${digits}+`,
    label: exact && count === 1 ? noun : `${noun}s`,
  }
}

const gate = createGate(OG_MAX_IN_FLIGHT)

type Context = { params: Promise<{ chainId: string; projectId: string }> }

export async function GET(request: NextRequest, context: Context) {
  const raw = await context.params
  const chainId = Number(raw.chainId)
  const projectId = Number(raw.projectId)
  if (
    !Number.isSafeInteger(chainId) ||
    chainId <= 0 ||
    !Number.isSafeInteger(projectId) ||
    projectId <= 0
  ) {
    return new Response(null, { status: 400 })
  }

  const response = await gate(async () => {
    const card = await render(request, chainId, projectId)
    // ImageResponse draws while its body streams, so the body is read here to
    // keep the render inside the gate.
    return new Response(await card.arrayBuffer(), { status: card.status, headers: card.headers })
  }, request.signal)
  return response ?? turnedAway(503, SHED_RETRY_AFTER_SECONDS)
}

async function render(request: NextRequest, chainId: number, projectId: number): Promise<Response> {
  // Decided before the read: the explorer card draws no metrics, so its
  // preview skips the stats reads entirely.
  const explorer = request.nextUrl.searchParams.get('site') === 'juicescan'
  const item = parseShopItem(request.nextUrl.searchParams)
  if (!item && (request.nextUrl.searchParams.has('item') || request.nextUrl.searchParams.has('collection'))) return new Response(null, { status: 400 })
  const activity = item ? null : parseActivityLink(request.nextUrl.searchParams)
  if (!activity && request.nextUrl.searchParams.has('activity')) return new Response(null, { status: 400 })
  const preview = await getCardLinkPreview(chainId, projectId, !explorer && !item && !activity)
    .then(project => ({ project, unavailable: false }))
    .catch(() => ({ project: null, unavailable: true }))
  if (preview.unavailable) return new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store' } })
  const project = preview.project
  if (!project) return new Response(null, { status: 404 })

  const tier = item ? await getShopItemPreview(chainId, projectId, project.isRevnet, item).catch(() => undefined) : null
  if (tier === undefined) return new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store' } })
  if (item && !tier) return new Response(null, { status: 404 })
  const shared = activity ? await getActivityPreview(chainId, projectId, activity, { card: true }).catch(() => undefined) : null
  if (shared === undefined) return new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store' } })
  if (activity && !shared) return new Response(null, { status: 404 })
  // A shared row: its title, then who acted where and their note; its own picture or none,
  // since the project's logo would read as an item nobody bought.
  const name = shared?.title ?? tier?.name ?? project.name
  // A purchase's "Bought" sits on its own line above the item's name.
  const cardName = shared?.label ? shared.name : name
  const tagline = shared ? [shared.by ? `${shared.by} on ${project.name}` : project.name, shared.note ? `“${shared.note}”` : null].filter(Boolean).join(' ')
    : tier ? project.name : project.tagline
  const explorerTagline = tier ? `${project.name} — ${tier.price}` : tagline
  if (explorer && request.nextUrl.searchParams.get('format') === 'json') {
    return Response.json({ name, tagline: explorerTagline }, { headers: CARD_CACHE_HEADERS })
  }

  const resolvedLogo = projectLogoUrl(shared ? shared.pictureUri : tier ? tier.logoUri : project.logoUri)
  // Not `request.nextUrl.origin`: behind the platform proxy that is the container's bind
  // address (https://0.0.0.0:8080/...), which this renderer cannot fetch, and the card
  // silently loses its logo.
  const origin = process.env.NEXT_PUBLIC_SITE_URL ?? request.nextUrl.origin
  const logoUrl = await logoDataUri(
    resolvedLogo?.startsWith('/') ? new URL(resolvedLogo, origin).href : resolvedLogo, !!tier || !!shared?.pictureUri,
  )
  const imageOptions = { width: 1200, height: 630, fonts, headers: CARD_CACHE_HEADERS }
  if (explorer) {
    const hideArt = Boolean(shared && !logoUrl)
    const renderKey = ogCardCacheKey(
      chainId,
      projectId,
      JSON.stringify(['juicescan', shared?.label ?? '', cardName, explorerTagline ?? '', logoUrl ?? '', hideArt, item?.tierId]),
    )
    return cachedOgCard(renderKey, async () =>
      new ImageResponse(
        <JuicescanShareCard name={cardName} label={shared?.label} tagline={explorerTagline} tierId={item?.tierId} logoUrl={logoUrl} hideArt={hideArt} chainId={chainId} projectId={projectId} />,
        imageOptions,
      ),
    )
  }
  // Whole code point, not charAt: half a surrogate pair draws as a broken glyph.
  const initial = cardName.match(/^./su)?.[0].toUpperCase() || 'J'
  // Each metric stands or falls on its own: a failed volume read never hides a
  // verified holder count, and the other way around.
  const volume = volumeFigure(project.volumeUsd)
  const holders = holdersFigure(project.holders, project.isRevnet)
  const figures = tier ? [{ value: tier.price, label: 'Item price' }] : [volume === null ? null : { value: volume, label: PROJECT_TOTAL_LABEL }, holders]
    .filter(figure => figure !== null)
  const figureSize = figures.reduce((length, figure) => length + figure.value.length, 0) > 12 ? 47 : 64
  // The typography column is 600px wide: 1200 minus the two 64px page
  // gutters, the 408px art column and the column's own 64px right padding.
  const headline = fitShareTitle(cardName, {
    width: 600,
    tracking: 0,
    startSize: nameFontSize(cardName),
    minSize: 44,
  })

  const renderKey = ogCardCacheKey(
    chainId,
    projectId,
    JSON.stringify(['juicebox', shared?.label ?? '', cardName, tagline ?? '', logoUrl ?? '', volume ?? '', holders ?? '', tier?.price]),
  )
  return cachedOgCard(renderKey, async () =>
    new ImageResponse(
      <div
        style={{
          background: BONE,
          color: INK,
          display: 'flex',
          height: '100%',
          padding: '0 64px',
          width: '100%',
        }}
      >
        {/* Typography column on Bone. */}
        <div
          style={{
            display: 'flex',
            flex: 1,
            flexDirection: 'column',
            minWidth: 0,
            padding: '64px 64px 56px 0',
          }}
        >
          {/* Satori does not clip overflow: an unclamped name or tagline runs
              straight through the footer below, so both are clamped and the
              footer refuses to shrink. The fitted name holds two measured lines;
              the clamp is the backstop. */}
          {shared?.label ? (
            <div style={{ color: SMOKE, display: 'flex', fontSize: 34, lineHeight: 1.2, marginBottom: 12 }}>
              {shared.label}
            </div>
          ) : null}
          <div
            style={{
              display: 'block',
              fontSize: headline.fontSize,
              fontWeight: 700,
              lineClamp: 2,
              lineHeight: 1.05,
              wordBreak: 'break-word',
            }}
          >
            {headline.text}
          </div>
          {tagline ? (
            <div
              style={{
                color: SMOKE,
                display: 'block',
                fontSize: 34,
                // Two lines, not three: the metrics below are taller than the
                // payment line they replace, and the 630px frame has no slack.
                lineClamp: 2,
                lineHeight: 1.35,
                marginTop: 24,
                wordBreak: 'break-word',
              }}
            >
              {tagline}
            </div>
          ) : null}

          {figures.length > 0 ? (
            <div style={{ display: 'flex', flexShrink: 0, gap: 38, marginTop: 38 }}>
              {figures.map(({ value, label }) => (
                <div key={label} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ display: 'flex', fontSize: figureSize, fontWeight: 700, lineHeight: 1 }}>{value}</div>
                  <div style={{ display: 'flex', color: SMOKE, fontSize: 33, lineHeight: 1 }}>{label}</div>
                </div>
              ))}
            </div>
          ) : null}
        </div>

        <div
          style={{
            alignItems: 'flex-end',
            display: 'flex',
            flexDirection: 'column',
            flexShrink: 0,
            gap: 38,
            paddingTop: 64,
            width: 408,
          }}
        >
          {shared && !logoUrl ? (
            <div style={{ display: 'flex', height: 408 }} />
          ) : logoUrl ? (
            // Satori rejects string width/height ("Invalid value 360…") and then
            // renders nothing, which left a hole where every project logo belongs.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={logoUrl}
              alt=""
              width={408}
              height={408}
              style={{ objectFit: 'contain', objectPosition: 'right center' }}
            />
          ) : (
            <div
              style={{
                alignItems: 'center',
                display: 'flex',
                height: 408,
                justifyContent: 'center',
                fontSize: 208,
                fontWeight: 700,
                lineHeight: 1,
              }}
            >
              {initial}
            </div>
          )}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img alt="" width={280} height={63} src={brandWordmark} />
        </div>
      </div>,
      imageOptions,
    ),
  )
}
