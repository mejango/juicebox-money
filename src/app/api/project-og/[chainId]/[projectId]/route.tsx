import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ImageResponse } from 'next/og'
import type { NextRequest } from 'next/server'
import sharp from 'sharp'
import { JuicescanShareCard } from '@/lib/juicescan-share-card'
import { readBoundedBytes } from '@/lib/bounded-bytes'
import { formatUsd18, projectLogoUrl } from '@/lib/format'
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
const LOGO_MAX_BYTES = 8 * 1024 * 1024
const LOGO_MAX_PIXELS = 4096 * 4096
const LOGO_FETCH_TIMEOUT_MS = 6_000

// Juicebox Design System 2023 (tailwind.config.mjs): bone, ink, smoke-700, smoke-200.
const BONE = '#FFF7E8'
const INK = '#1A1A1A'
const SMOKE = '#575344'
// A quiet neutral field: it harmonizes with Bone and frames light and dark
// artwork alike, letting the project's own art supply the card's color.
const SMOKE_200 = '#E7E3DC'

// Satori supports WOFF; these are the site's licensed webfonts repackaged from WOFF2.
const fonts = [
  { name: 'Agrandir', data: readFileSync(join(process.cwd(), 'public/fonts/PPAgrandir-Medium.woff')), weight: 400 as const },
  { name: 'Agrandir', data: readFileSync(join(process.cwd(), 'public/fonts/PPAgrandir-WideBold.woff')), weight: 700 as const },
]
const brandIcon = 'data:image/svg+xml;base64,' +
  readFileSync(join(process.cwd(), 'public/assets/juicebox-safe-icon.svg')).toString('base64')

/**
 * The logo as a 432px PNG data URI, or null. Satori only draws PNG, JPEG, GIF
 * and SVG, so a webp/avif logo (what most project logos are) rendered as a
 * blank square; a fetch it cannot complete rendered the same. Converting here
 * covers every format sharp reads and keeps the card independent of the
 * renderer's own network reach.
 */
async function logoDataUri(source: string | null): Promise<string | null> {
  if (!source) return null
  try {
    let bytes: Buffer
    if (source.startsWith('data:')) {
      const comma = source.indexOf(',')
      const header = source.slice(0, comma)
      const payload = source.slice(comma + 1)
      bytes = header.endsWith(';base64')
        ? Buffer.from(payload, 'base64')
        : Buffer.from(decodeURIComponent(payload), 'utf8')
    } else {
      const response = await fetch(source, {
        signal: AbortSignal.timeout(LOGO_FETCH_TIMEOUT_MS),
        cache: 'no-store',
      })
      if (!response.ok) {
        void response.body?.cancel().catch(() => {})
        return null
      }
      const body = await readBoundedBytes(response, LOGO_MAX_BYTES, 'Project logo')
      bytes = Buffer.from(body.buffer)
    }
    const png = await sharp(bytes, { animated: false, limitInputPixels: LOGO_MAX_PIXELS })
      .resize(432, 432, { fit: 'inside', withoutEnlargement: true })
      .png()
      .toBuffer()
    return `data:image/png;base64,${png.toString('base64')}`
  } catch {
    return null
  }
}

/** A headline size the 584px column holds in three clamped lines at 700 weight. */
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
  const noun = isRevnet ? 'Owner' : 'Holder'
  return {
    value: exact ? digits : `${digits}+`,
    label: exact && count === 1 ? noun : `${noun}s`,
  }
}

const gate = createGate(OG_MAX_IN_FLIGHT)

type Context = { params: Promise<{ chainId: string; projectId: string }> }

export async function GET(request: NextRequest, context: Context) {
  const response = await gate(async () => {
    const card = await render(request, context)
    // ImageResponse draws while its body streams, so the body is read here to
    // keep the render inside the gate.
    return new Response(await card.arrayBuffer(), { status: card.status, headers: card.headers })
  }, request.signal)
  return response ?? turnedAway(503, SHED_RETRY_AFTER_SECONDS)
}

async function render(request: NextRequest, { params }: Context): Promise<Response> {
  const raw = await params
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

  // Decided before the read: the explorer card draws no metrics, so its
  // preview skips the stats reads entirely.
  const explorer = request.nextUrl.searchParams.get('site') === 'juicescan'
  const preview = await getCardLinkPreview(chainId, projectId, !explorer)
    .then(project => ({ project, unavailable: false }))
    .catch(() => ({ project: null, unavailable: true }))
  if (preview.unavailable) return new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store' } })
  const project = preview.project
  if (!project) return new Response(null, { status: 404 })

  if (explorer && request.nextUrl.searchParams.get('format') === 'json') {
    return Response.json({ name: project.name, tagline: project.tagline }, { headers: CARD_CACHE_HEADERS })
  }

  const resolvedLogo = projectLogoUrl(project.logoUri)
  // Not `request.nextUrl.origin`: behind the platform proxy that is the container's bind
  // address (https://0.0.0.0:8080/...), which this renderer cannot fetch, and the card
  // silently loses its logo.
  const origin = process.env.NEXT_PUBLIC_SITE_URL ?? request.nextUrl.origin
  const logoUrl = await logoDataUri(
    resolvedLogo?.startsWith('/') ? new URL(resolvedLogo, origin).href : resolvedLogo,
  )
  // Whole code point, not charAt: half a surrogate pair draws as a broken glyph.
  const initial = [...project.name][0]?.toUpperCase() || 'J'
  // Each metric stands or falls on its own: a failed volume read never hides a
  // verified holder count, and the other way around.
  const volume = volumeFigure(project.volumeUsd)
  const holders = holdersFigure(project.holders, project.isRevnet)
  const figures = [volume === null ? null : { value: volume, label: 'Payment volume' }, holders]
    .filter(figure => figure !== null)
  const figureSize = figures.reduce((length, figure) => length + figure.value.length, 0) > 12 ? 47 : 64

  return new ImageResponse(
    explorer
      ? <JuicescanShareCard name={project.name} tagline={project.tagline} logoUrl={logoUrl} chainId={chainId} projectId={projectId} />
      : <div
      style={{
        background: BONE,
        color: INK,
        display: 'flex',
        height: '100%',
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
          padding: '64px 56px 56px 64px',
        }}
      >
        {/* Satori does not clip overflow: an unclamped name or tagline runs
            straight through the footer below, so both are clamped and the
            footer refuses to shrink. */}
        <div
          style={{
            display: 'block',
            fontSize: nameFontSize(project.name),
            fontWeight: 700,
            lineClamp: 3,
            lineHeight: 1.05,
            wordBreak: 'break-word',
          }}
        >
          {project.name}
        </div>
        {project.tagline ? (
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
            {project.tagline}
          </div>
        ) : null}

        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            flexShrink: 0,
            gap: 28,
            marginTop: 'auto',
            paddingTop: 32,
          }}
        >
          {figures.length > 0 ? (
            <div style={{ display: 'flex', gap: 38 }}>
              {figures.map(({ value, label }) => (
                <div key={label} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ display: 'flex', fontSize: figureSize, fontWeight: 700, lineHeight: 1 }}>{value}</div>
                  <div style={{ display: 'flex', color: SMOKE, fontSize: 33, lineHeight: 1 }}>{label}</div>
                </div>
              ))}
            </div>
          ) : null}
          <div style={{ alignItems: 'center', display: 'flex', gap: 16 }}>
            {/* The same Juicebox mark used by the wallet connector. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img alt="" width={48} height={48} src={brandIcon} />
            <div style={{ display: 'flex', fontSize: 39, fontWeight: 700 }}>Juicebox</div>
          </div>
        </div>
      </div>

      {/* Artwork pane: a quiet neutral field holding the contained art. */}
      <div
        style={{
          alignItems: 'center',
          background: SMOKE_200,
          display: 'flex',
          flexShrink: 0,
          height: '100%',
          justifyContent: 'center',
          width: 480,
        }}
      >
        <div
          style={{
            alignItems: 'center',
            background: BONE,
            borderRadius: 32,
            display: 'flex',
            height: 432,
            justifyContent: 'center',
            overflow: 'hidden',
            width: 432,
          }}
        >
          {logoUrl ? (
            // Satori rejects string width/height ("Invalid value 360…") and then
            // renders nothing, which left a hole where every project logo belongs.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={logoUrl}
              alt=""
              width={408}
              height={408}
              style={{ objectFit: 'contain' }}
            />
          ) : (
            <div
              style={{
                display: 'flex',
                fontSize: 208,
                fontWeight: 700,
                lineHeight: 1,
              }}
            >
              {initial}
            </div>
          )}
        </div>
      </div>
    </div>,
    {
      width: 1200,
      height: 630,
      fonts,
      headers: CARD_CACHE_HEADERS,
    },
  )
}
