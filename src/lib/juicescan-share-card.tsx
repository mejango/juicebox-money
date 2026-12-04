import { displayChainName } from './chainDisplay'

/** The explorer's peach and teal scanning frame, with the same verified artwork as Juicebox. */
export function JuicescanShareCard({ name, tagline, logoUrl, chainId, projectId }: {
  name: string
  tagline?: string | null
  logoUrl: string | null
  chainId: number
  projectId: number
}) {
  const ink = '#2c2018'
  const teal = '#0b6262'
  const title = Array.from(name.trim()).slice(0, 62).join('') + (Array.from(name.trim()).length > 62 ? '…' : '')
  const size = title.length > 37 ? 60 : title.length > 20 ? 76 : title.length > 11 ? 96 : 112
  const line = tagline?.replace(/\s+/gu, ' ').trim()
  const description = line ? Array.from(line).slice(0, 86).join('') + (Array.from(line).length > 86 ? '…' : '') : null
  return <div style={{ display: 'flex', flexDirection: 'column', width: '100%', height: '100%', background: '#f6c9c0', color: ink, padding: '48px 58px' }}>
    <div style={{ display: 'flex', alignItems: 'center', color: teal, fontWeight: 700, fontSize: 40, letterSpacing: 3 }}>
      <span style={{ display: 'flex', height: 18, width: 18, background: teal, marginRight: 16 }} />
      JUICESCAN
    </div>
    <div style={{ display: 'flex', flexGrow: 1, alignItems: 'center', justifyContent: 'space-between' }}>
      <div style={{ display: 'flex', flexDirection: 'column', width: 706, paddingRight: 36 }}>
        <div style={{ display: 'flex', fontSize: size, fontWeight: 700, lineHeight: 1.04, letterSpacing: -2, wordBreak: 'break-word', lineClamp: 3 }}>{title}</div>
        {description ? <div style={{ display: 'flex', marginTop: 24, fontSize: 35, lineHeight: 1.14, lineClamp: 2, color: ink, wordBreak: 'break-word' }}>{description}</div> : null}
      </div>
      <div style={{ display: 'flex', width: 350, height: 350, alignItems: 'center', justifyContent: 'center', border: '3px solid #0b6262', background: '#fcdfd8', overflow: 'hidden' }}>
        {logoUrl
          // The caller provides a decoded, size-limited raster data URI for Satori.
          // eslint-disable-next-line @next/next/no-img-element
          ? <img alt="" src={logoUrl} width={318} height={318} style={{ objectFit: 'contain' }} />
          : <div style={{ display: 'flex', color: teal, fontSize: 132, fontWeight: 700 }}>{Array.from(title)[0] ?? '#'}</div>}
      </div>
    </div>
    <div style={{ display: 'flex', width: '100%', paddingTop: 18, borderTop: '3px solid #0b6262', justifyContent: 'space-between', fontSize: 38, color: teal }}>
      <span>{displayChainName(chainId)}</span><span>PROJECT #{projectId}</span>
    </div>
  </div>
}
