import type { Metadata, Viewport } from 'next'
import localFont from 'next/font/local'
import './globals.css'
import logoIcon from '@/assets/brand/logo-icon.svg'
import { SiteFooter } from '@/components/SiteFooter'
import { SiteNavigation } from '@/components/SiteNavigation'
import { Providers } from '@/providers/Providers'
import { HeldWritesNotice } from '@/components/ui/HeldWritesNotice'
import { ScrollToTop } from '@/components/ScrollToTop'
import { JUICEBOX_ONE_LINER } from '@/lib/one-liner'

const siteOrigin =
  process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3001'
// Preview deployments have no canonical domain, so they fall back to the Railway host
// that actually serves them. Once a custom domain is configured it is the public name and
// the one every card should advertise.
const railwayDomain = process.env.RAILWAY_PUBLIC_DOMAIN?.trim()
const assetOrigin =
  process.env.NEXT_PUBLIC_SITE_URL ??
  (railwayDomain && /^[a-z0-9.-]+$/iu.test(railwayDomain)
    ? `https://${railwayDomain}`
    : siteOrigin)
const socialImage = new URL('/assets/juicebox-share.png?v=3', assetOrigin).href
const socialAlt = 'Juicebox. Fund your thing. Accept money from anyone, anywhere, on your terms.'
const siteTitle = 'Juicebox - fund your thing'
const siteDescription = JUICEBOX_ONE_LINER

// The brand's three faces (DESIGN.md §Type), self-hosted from /public/fonts.
// Headings — PP Agrandir Medium.
const agrandir = localFont({
  src: '../../public/fonts/PPAgrandir-Medium.woff2',
  weight: '500',
  variable: '--font-agrandir',
  display: 'swap',
  fallback: ['-apple-system', 'Helvetica Neue', 'Arial', 'sans-serif'],
})

// Display — PP Agrandir Wide Bold (big statements only). Every display line is
// bold; each face listed here is preloaded on every page, so only that one is.
const agrandirWide = localFont({
  src: '../../public/fonts/PPAgrandir-WideBold.woff2',
  weight: '700',
  variable: '--font-agrandir-wide',
  display: 'swap',
  fallback: ['-apple-system', 'Helvetica Neue', 'Arial', 'sans-serif'],
})

// Body & UI — Beatrice.
const beatrice = localFont({
  src: [
    {
      path: '../../public/fonts/Beatrice-Regular.woff2',
      weight: '400',
      style: 'normal',
    },
    {
      path: '../../public/fonts/Beatrice-Medium.woff2',
      weight: '500',
      style: 'normal',
    },
  ],
  variable: '--font-beatrice',
  display: 'swap',
  fallback: ['-apple-system', 'Helvetica Neue', 'Arial', 'sans-serif'],
})

export const metadata: Metadata = {
  metadataBase: new URL(siteOrigin),
  title: {
    default: siteTitle,
    template: '%s | Juicebox',
  },
  description: siteDescription,
  icons: {
    icon: logoIcon.src,
  },
  openGraph: {
    title: siteTitle,
    description: siteDescription,
    url: '/',
    type: 'website',
    images: [
      {
        url: socialImage,
        width: 1200,
        height: 630,
        alt: socialAlt,
        type: 'image/png',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: siteTitle,
    description: siteDescription,
    images: [{ url: socialImage, alt: socialAlt }],
  },
}

export const viewport: Viewport = {
  themeColor: '#FFF7E8',
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html
      lang="en"
      className={`${agrandir.variable} ${agrandirWide.variable} ${beatrice.variable}`}
    >
      <head>
        {/* Plain tags, not metadata.alternates: a page that sets its own canonical replaces that whole field. */}
        <link rel="alternate" type="text/markdown" href="/skill.md" title="Agent skill" />
        <link rel="alternate" type="text/plain" href="/llms.txt" title="llms.txt" />
        {/* Privacy-friendly analytics by Plausible: no cookies, no personal data. Custom events: src/lib/analytics.ts. */}
        {process.env.NEXT_PUBLIC_DETERMINISTIC_BROWSER === 'true' ? null : (
          <>
            <script async src="https://plausible.io/js/pa-yGbR5knPsdgJ63v1eIHZY.js" />
            <script
              dangerouslySetInnerHTML={{
                __html:
                  'window.plausible=window.plausible||function(){(plausible.q=plausible.q||[]).push(arguments)},plausible.init=plausible.init||function(i){plausible.o=i||{}};plausible.init()',
              }}
            />
          </>
        )}
      </head>
      <body className="flex min-h-screen flex-col">
        <a
          href="#main-content"
          className="sr-only fixed left-4 top-4 z-50 rounded-lg bg-white px-4 py-3 font-medium text-bluebs-800 shadow-lg focus:not-sr-only"
        >
          Skip to content
        </a>
        <Providers>
          <ScrollToTop />
          <header className="sticky top-0 z-40 border-b border-smoke-200 bg-bone/90 backdrop-blur">
            <SiteNavigation />
          </header>

          <main id="main-content" tabIndex={-1} className="flex-1 scroll-mt-28">{children}</main>

          <SiteFooter />
          <HeldWritesNotice />

        </Providers>
      </body>
    </html>
  )
}
