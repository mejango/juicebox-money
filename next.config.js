/** @type {import('next').NextConfig} */
const { PHASE_DEVELOPMENT_SERVER } = require('next/constants')

const securityHeaders = [
  {
    key: 'Content-Security-Policy',
    value: "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors https://app.safe.global https://app.5afe.dev https://plugin.money https://www.plugin.money https://crop.top https://croptop.eth.sucks",
  },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Permitted-Cross-Domain-Policies', value: 'none' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  {
    key: 'Permissions-Policy',
    value: 'camera=(), microphone=(), geolocation=()',
  },
]

module.exports = phase => ({
  // Emit a self-contained server tree for the production OCI image. Keep
  // tracing rooted here because the monorepo parent also has a lockfile.
  output: 'standalone',
  outputFileTracingRoot: __dirname,
  // The git SHA is set at build and run time by the Dockerfile. Next appends it
  // to asset URLs and navigation requests, and hard-navigates a tab whose
  // deployment differs from the server's instead of failing on stale chunks.
  deploymentId: process.env.NEXT_PUBLIC_VERSION,
  // Keep development and production artifacts separate. Running `next build`
  // while the dev server is active otherwise leaves their webpack chunks
  // mixed together and causes intermittent MODULE_NOT_FOUND errors.
  distDir:
    process.env.NEXT_DIST_DIR ||
    (phase === PHASE_DEVELOPMENT_SERVER ? '.next-dev' : '.next'),
  reactStrictMode: true,
  poweredByHeader: false,
  experimental: {
    // Preserve the SDK's ergonomic barrels while compiling client routes from
    // the narrow v6 modules they actually use.
    optimizePackageImports: ['@bananapus/nana-sdk-core'],
  },
  // `page.browsertest.tsx` files are routes ONLY in the deterministic browser
  // build the Playwright suite compiles. They never reach a production image:
  // without the extra extension Next does not treat the file as a route at
  // all, so nothing is emitted and nothing is reachable.
  pageExtensions:
    process.env.NEXT_PUBLIC_DETERMINISTIC_BROWSER === 'true'
      ? ['tsx', 'ts', 'jsx', 'js', 'browsertest.tsx']
      : ['tsx', 'ts', 'jsx', 'js'],
  webpack: (config, { webpack, dev, isServer }) => {
    if (!dev && !isServer) {
      // Project stats, cards and loading screens all use the same amount and USD formatters.
      config.optimization.splitChunks.cacheGroups.displayFormatting = {
        test: /[\\/]src[\\/]lib[\\/]format\.ts$/,
        name: 'display-formatting',
        chunks: 'all',
        minChunks: 2,
        enforce: true,
      }
      // Wallet actions share their saved-write and resume machinery across independently loaded dialogs.
      config.optimization.splitChunks.cacheGroups.reviewedWrites = {
        test: /[\\/]src[\\/]lib[\\/](?:write-holds|reviewed-send)\.ts$/,
        name: 'reviewed-writes',
        chunks: 'all',
        minChunks: 2,
        enforce: true,
      }
    }
    // @coinbase/wallet-sdk's HeartbeatWorker ends in `export {}`, which the
    // minifier rejects in a classic worker script. Use our vendored copy
    // (identical, minus the module marker).
    config.plugins.push(
      new webpack.NormalModuleReplacementPlugin(
        /[\\/]HeartbeatWorker(\.js)?$/,
        require('path').resolve(__dirname, 'src/vendor/HeartbeatWorker.js'),
      ),
    )
    return config
  },
  images: {
    // Project media is content-addressed (IPFS), so optimized variants can be
    // cached aggressively. Bundled artwork uses hashed static imports and is
    // served immutable independently of this TTL.
    minimumCacheTTL: 60 * 60 * 24 * 365,
    remotePatterns: [
      { protocol: 'https', hostname: 'juicebox.center', pathname: '/ipfs/**' },
    ],
  },
  async headers() {
    return [
      { source: '/(.*)', headers: securityHeaders },
      {
        source: '/manifest.json',
        headers: [{ key: 'Access-Control-Allow-Origin', value: '*' }],
      },
      // Next serves public/ files with max-age=0, and link-preview proxies
      // (Discord's included) won't hold onto uncacheable media — the embed
      // keeps its blurhash placeholder and never shows the image. These are
      // stable brand assets; a day of cache is safe and correct.
      {
        source: '/assets/:path*',
        headers: [
          {
            key: 'Cache-Control',
            value: 'public, max-age=86400, stale-while-revalidate=604800',
          },
        ],
      },
    ]
  },
  // One origin for the app, so wallet sign-in and framing allowlists name only
  // juicebox.money.
  async redirects() {
    return [
      {
        source: '/:path*',
        has: [{ type: 'host', value: 'www.juicebox.money' }],
        destination: 'https://juicebox.money/:path*',
        permanent: true,
      },
    ]
  },
})
