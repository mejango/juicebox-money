import { displayChainName } from './chainDisplay'
import { boundedShareText, fitShareTitle } from './share-title-fit'

/** The explorer's peach and teal scanning frame, with the same verified artwork as Juicebox. */
export function JuicescanShareCard({ name, label, tagline, logoUrl, hideArt = false, chainId, projectId, tierId }: {
  name: string
  /** Optional muted kicker above the headline (for example, "Bought" on a purchase card). */
  label?: string | null
  tagline?: string | null
  logoUrl: string | null
  /** Omit the right-hand artwork frame when a shared activity has no picture of its own. */
  hideArt?: boolean
  chainId: number
  projectId: number
  tierId?: number
}) {
  const ink = '#2c2018'
  const teal = '#0b6262'
  const textColumnWidth = hideArt ? 1040 : 670
  const maxStart = label ? 88 : 112
  const size = Math.min(maxStart, name.length > 37 ? 60 : name.length > 20 ? 76 : name.length > 11 ? 96 : 112)
  // The headline column is 670px with artwork (706px minus 36px right padding) or full inner width without it.
  const fitted = fitShareTitle(name, { width: textColumnWidth, tracking: -2, startSize: size, minSize: 48 })
  const description = tagline ? boundedShareText(tagline) : null
  return <div style={{ display: 'flex', flexDirection: 'column', width: '100%', height: '100%', background: '#f6c9c0', color: ink, padding: '48px 58px' }}>
    <div style={{ display: 'flex', alignItems: 'center', color: teal, fontWeight: 700, fontSize: 40, letterSpacing: 3 }}>
      <span style={{ display: 'flex', height: 18, width: 18, background: teal, marginRight: 16 }} />
      JUICESCAN
    </div>
    <div style={{ display: 'flex', flexGrow: 1, alignItems: 'center', justifyContent: 'space-between' }}>
      <div style={{ display: 'flex', flexDirection: 'column', width: hideArt ? '100%' : 706, paddingRight: hideArt ? 0 : 36 }}>
        {label ? <div style={{ display: 'flex', color: teal, fontSize: 34, lineHeight: 1.2, marginBottom: 10 }}>{label}</div> : null}
        {/* display block: Satori only honors lineClamp on block text, and the
            fitted name holds two measured lines clear of the footer rule. */}
        <div style={{ display: 'block', fontSize: fitted.fontSize, fontWeight: 700, lineHeight: 1.04, letterSpacing: -2, wordBreak: 'break-word', lineClamp: 2 }}>{fitted.text}</div>
        {description ? <div style={{ display: 'block', marginTop: 24, fontSize: 35, lineHeight: 1.14, lineClamp: 2, color: ink, wordBreak: 'break-word' }}>{description}</div> : null}
      </div>
      {hideArt ? null : (
        <div style={{ display: 'flex', width: 350, height: 350, alignItems: 'center', justifyContent: 'center', border: '3px solid #0b6262', background: '#fcdfd8', overflow: 'hidden' }}>
          {logoUrl
            // The caller provides a decoded, size-limited raster data URI for Satori.
            // eslint-disable-next-line @next/next/no-img-element
            ? <img alt="" src={logoUrl} width={318} height={318} style={{ objectFit: 'contain' }} />
            : <div style={{ display: 'flex', color: teal, fontSize: 132, fontWeight: 700 }}>{Array.from(fitted.text)[0] ?? '#'}</div>}
        </div>
      )}
    </div>
    <div style={{ display: 'flex', width: '100%', paddingTop: 18, borderTop: '3px solid #0b6262', justifyContent: 'space-between', fontSize: 38, color: teal }}>
      <span>{displayChainName(chainId)}</span><span>{tierId ? `ITEM #${tierId}` : `PROJECT #${projectId}`}</span>
    </div>
  </div>
}
