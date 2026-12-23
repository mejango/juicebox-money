import { spawn } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { createServer } from 'node:net'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { gzipSync } from 'node:zlib'
import {
  deterministicEnvironment,
  fixtureOrigin,
  fixturePort,
} from './lib/browser-environment.mjs'
import { referencedChunks } from './lib/referenced-chunks.mjs'
import { vendorWallets } from './lib/vendor-wallets.mjs'

// First-load JavaScript per route is what a visitor downloads before the page is
// interactive: every non-`nomodule` script the server-rendered HTML references,
// in its script tags and in the RSC payload the client hydrates from. Next's
// merged client-reference manifests can't stand in for it: inside a route group
// a client module shared by two entries carries the chunk list of whichever
// entry merged last, so leaks between routes read as nothing, and chunk paths
// carrying the deployment's `?dpl=` suffix were dropped outright (the /[urn]
// ceiling read 168.7 KiB against a real ~639). This check starts the
// deterministic browser build against the fail-fast fixture, fetches every
// shipped page route and gzips what its HTML references. Each ceiling is the
// route's measured size rounded up, plus 1 KiB so a one-line fix does not
// need a budget change; lower it when a change shrinks the route.
//
// Run after `npm run build:browser`. Every shipped page route must be listed.
const KIB = 1024
const account = `0x${'1'.repeat(40)}`
// Pages stream, so a 404 or a failed server render still answers 200 and
// would be measured in the route's place. `text` is what the page itself
// renders; a notFound() carries Next's HTTP fallback digest, and a section
// whose server render threw is handed to the client with `$RX(`.
const NOT_FOUND_DIGEST = 'NEXT_HTTP_ERROR_FALLBACK;404'
const RENDER_ERROR = '$RX('
// Next 16.4.2 (security fix for GHSA-2464-fhr4-w9xw) adds 0.3 to 1.2 KiB to every route's framework chunks.
const routes = [
  // 342 -> 345: core's reviewed run and Relayr round plan (SDK 4.0.0).
  // 345 -> 346, /create 400 -> 402, /[urn] 526 -> 528, /account 419 -> 420, all scripts 2687 -> 2700:
  // read recovery, RPC lanes, shop checkout and shared create review rows from the UX review.
  // 346 -> 347, /create 402 -> 407, /[urn] 528 -> 533, /account 420 -> 425: SDK 6 recognizes every
  // buyback, router and gateway generation projects still use.
  // 347 -> 348: the dashboard home layout restored (matches revnet), measured 347.0 on CI.
  // 348 -> 349, /create 407 -> 409, /account 425 -> 427: one reviewed run vocabulary (SDK run status, held writes),
  // shared tab locks and explicit dialog states; measured 348.3, 408.1 and 426.3.
  // /[urn] 533 -> 535: SDK 6.3.0 keeps lost-lock outcomes and owns the dismissal rule; measured 534.8.
  // /[urn] 535 -> 536: the shared header's phone logo takes its wordmark away letter by letter; measured 535.2.
  // /[urn] 536 -> 537: the Safe nonce prompt joins the shared review queue; measured 536.1.
  { route: '/', path: '/', kib: 349, text: 'Fund your' },
  { route: '/learn', path: '/learn', kib: 225, text: 'Learn Juicebox' },
  { route: '/build', path: '/build', kib: 227, text: 'Build on Juicebox' },
  { route: '/build/first-payment', path: '/build/first-payment', kib: 225, text: 'Your first Juicebox payment' },
  { route: '/audit', path: '/audit', kib: 230, text: 'Verify Juicebox' },
  // 395 -> 397 and /[urn] 504 -> 517: writes to another chain's deployment confirm the pair onchain with the SDK's
  // resolveSuckers, which brings every version's address table (jbContractAddress). A v6-only reader in the SDK takes it back.
  // 397 -> 399 and /[urn] 517 -> 519: Next 16.4.2.
  // 399 -> 398: SDK 4.0.0 Relayr round plan, measured 397.0.
  // Ordered stage preparation and receipt verification: measured 399.4 KiB.
  // /create 409 -> 411: items pin their media on choose and the shared .jb draft is exported in place; the
  // draft schema and mapper load only when a file is imported or exported. Measured 410.0.
  // /create 411 -> 413: the description's formatting buttons and preview, shared with the
  // project's edit form. Measured 412.7.
  // 413 -> 414: the launch step's raw settings and audit prompt.
  // 414 -> 414.5: the shared header copy buttons (Share streams its link version) measure 414.1 KiB.
  // 414.5 -> 415.5: the link icon on Share and the activity title text measure 415.1 KiB.
  // 415.5 -> 416.5: SDK 6.15.0's not-enough-ETH checks before signing measure 415.9 KiB.
  { route: '/create', path: '/create', kib: 416.5, text: 'Start a project' },
  // 499 -> 502: the pay card decodes why a payment reverted (SDK 3.3.0 decodePayFailure) and offers a looser minimum.
  // 502 -> 503: activity labels amounts with the event's own token symbol and the floor history prices from balanceUsd.
  // 503 -> 504: the pay card and its review say when the pool's price couldn't be read (SDK 3.5.1 quoteFailed).
  // 519 -> 521: every project write runs through core's useReviewedRun (its send engine stays lazy), the SDK 4.0.0 Relayr round plan and late-settle handling.
  // 521 -> 523: SDK 5.0.0 (in-place follow, one ending for a sent step) measures 521.01 KiB.
  // 523 -> 526: buyback 2.0.0 rollout (move preset, LP move to the new pool) measures 525.0 KiB.
  // 537 -> 542: Permit2 pay authorization (plan, typed data, metadata), the SDK's project hook and router resolvers
  // and revnet fee netting in holder values: measured 541.2 KiB.
  // Configured Safe proxy and monthly-quota handling: measured just above542.0 KiB, rounded up only.
  // Bridge sends in activity and the unknown contracts card (its readers load on demand): measured 543.4 KiB, rounded up only.
  // 544 -> 545: the pay card quotes every listed terminal through the SDK's best-route rule: measured 544.1 KiB, rounded up only.
  // 545 -> 548: Edit rules queues through JBOmnichainDeployer (its call and ABI), the pay review reads each chain's
  // notice, and the Balance chart reads holdings and today's prices: measured 547.7 KiB, rounded up only.
  // 548 -> 549: the SDK's exact pay route choice (each route run as the payer) measures 548.2 KiB.
  // 549 -> 550: SDK 6.10.3's refusal status and hidden fee review pause measure just over 549.0 KiB.
  // 550 -> 551: moving Shop into Overview and suggesting a cart for a typed payment measures 550.3 KiB.
  // Confirmed payment receipt entry and saved-call recovery measured 551.2 KiB.
  // 552 -> 552.5: the Share button and its streamed link version measure 552.1 KiB.
  // 552.5 -> 553: seeding the server's pay card and price reads, plus the shop preview's ghost cards, measure 552.9 KiB.
  // 553 -> 554: the Plausible events on the project page and its owner, shop and pay flows measure 553.5 KiB.
  // 554 -> 554.5: the header's Share and audit actions measure whether they fit side by side (554.1 KiB).
  // 554.5 -> 555.5: Signal mode and the note's picture field (555.2 KiB).
  // 555.5 -> 558: each feed row's share link and the link icon measure 557.7 KiB.
  // 558 -> 558.5: the shop strip's community row and the Shop tab's community section.
  // 558.5 -> 559.5: Relayr forwarded-value simulation override and linked-chain prop for community posting.
  // 559.5 -> 561: the SDK's not-enough-ETH checks, read from the wallet's balance before signing; measured 560.4.
  { route: '/[urn]', path: '/eth:1', kib: 561, text: 'Browser Fixture Project' },
  // 406 -> 411: the SDK 4 wallet check, and SDK 4.0.0 reviewed Safe and Relayr sends.
  // Current-connector invocation plus nested Safe shop-policy decoding: measured 417.5 KiB.
  // 418 -> 419: the LP move action on holdings measures 418.4 KiB.
  // 427 -> 428: the shared Safe queue read and the indexer rate-limit pause measure 427.1 KiB.
  { route: '/account/[address]', path: `/account/${account}`, kib: 428, text: 'Holdings' },
  // A path a page rejects calls notFound(); pages stream, so it answers 200 with
  // the 404 page inside and loads that page's chunks too.
  { route: '/_not-found', path: '/account/not-an-account', kib: 225, text: 'This juicebox is empty', notFound: true },
]

const budgets = {
  // Every emitted chunk, including ones a visitor may never download.
  // WalletConnect (with @reown/appkit), Coinbase Wallet and Safe add ~690 KiB
  // of strictly lazy vendor SDK; the route ceilings and the lazy-load
  // assertions below are what protect first paint. History: git log -p.
  // 2621 -> 2624: the onchain pair check (SDK resolveSuckers) and Next 16.4.2.
  // 2624 -> 2669: core's reviewed send, its hook and held view in lazy chunks of their own; SDK 4.0.0 review plan, Relayr rounds and late-settle handling.
  // Explicit stage ordering, bounded signatures and confirmed-result recovery: measured 2671.5 KiB.
  // Acquisition and generic Safe policy guards: measured 2677.6 KiB, rounded up only.
  // Exact loan-source units and frozen repayment metadata: measured 2678.0 KiB, just above2678.
  // SDK 5.0.0 (in-place follow, Relayr proof retry): measured 2679.1 KiB, rounded up only.
  // Buyback 2.0.0 rollout presets and LP move: measured 2686.6 KiB, rounded up only.
  // SDK 6.1.0 published (run vocabulary, held writes, tab locks): measured 2701.2 KiB, rounded up only.
  // SDK 6.2.0 (run wrapper, lock fencing) and fenced journal saves: measured 2705.0 KiB locally and on CI, rounded up only.
  // SDK 6.3.0 (kept lost-lock outcomes, dismissal rule, shared lines): measured 2709.0 KiB, rounded up only.
  // Create-form phone pass (Market maker on payouts, optional shop settings, inline category): measured 2711.0 KiB, rounded up only.
  // Guide code copy buttons and the default payout recipient: measured 2713.5 KiB, rounded up only.
  // Token address prediction when extending a token to a new chain: measured 2716.4 KiB, rounded up only.
  // Permit2 pay authorization, the SDK's project hook and router resolvers, revnet fee netting: measured 2723.1 KiB, rounded up only.
  // Configured Safe proxy and monthly-quota handling: measured2724.3 KiB, rounded up only.
  // Activity chain filter, the empty terminal list rule and ordered direct sends: CI measured 2724.0 KiB and over, rounded up only.
  // Combined ordered-send and Safe proxy changes: measured2725.1 KiB, rounded up only.
  // The shared .jb draft (SDK schema plus this site's mapper, in their own on-demand chunk): measured 2734.8 KiB, rounded up only.
  // Shop item actions (edit details, set discount, remove) in the on-demand item modal: measured 2737.4 KiB, rounded up only.
  // Edit rules choices (cycle length, notice, issuance currency with its feed probe) and the allowance chain choice: measured 2740.1 KiB, rounded up only.
  // The project contract check in its own on-demand chunk, and bridge sends in activity: measured 2743.2 KiB, rounded up only.
  // 2744 -> 2746: the connect-a-chain owner action and the SDK's best-route pay rule: measured 2745.6 KiB.
  // 2746 -> 2747: round 9 (every launch through the omnichain deployer, the queue's carried-shop rule, the
  // pay notice versions, the Balance price notes, the feed's whole-moment rule): measured 2746.2 KiB.
  // 2747 -> 2748: the capped close of a liquidity re-band and its settle step in review: measured 2747.1 KiB.
  // 2748 -> 2749: shared display reads (price references, Safe queue, pending payments in one request) and
  // tab-aware polling: measured 2748.1 KiB.
  // 2749 -> 2751: the description's formatting buttons and preview: measured 2750.3 KiB.
  // Para removed: measured 1973.1 KiB, rounded up only.
  // Complete per-chain launch terms load on review; explicit split destinations and exact input checks: measured 1980.7 KiB.
  // Checkout suggestions, Overview placement and retryable Shop media measured 1981.1 KiB.
  // Retained-cart suggestions and earned shop credits measured 1982.2 KiB in CI.
  // Confirmed project receipts, including on-demand outcome decoding, measured 1985.8 KiB locally.
  // Shared project metrics and hydration measured 1987.2 KiB in Linux CI, rounded up only.
  // Dead-export removal shifted webpack splitChunks grouping to 1991.0 KiB in Linux CI (all per-route ceilings unchanged).
  // Bought items with their artwork under what the payer gets, in the progress and the review: measured 1992.3 KiB in Linux CI.
  // SDK 6.11.1 reads each reviewed call's arguments in the review's own chunk, off every page's path
  // (light pages back to 222 KiB): measured just over 1993.0 KiB locally.
  // 1999 -> 2000: Plausible's events across the pay, owner and create flows measure 1999.1 KiB.
  // 2000 -> 2001.5: per-wallet WalletConnect links, the in-app browser notice and sign-in failure events measure 2000.8 KiB.
  // 2001.5 -> 2003: Signal mode and the note's picture field measure 2002.2 KiB.
  // 2003 -> 2013: activity share links, the lazy shared-row dialog and the link icon measure 2012.1 KiB.
  // 2013 -> 2021: community items' dialogs and Croptop calls, a lazy chunk.
  // 2021 -> 2026: multi-chain community item posting via Relayr in the lazy modal chunk.
  // 2026 -> 2028: full SplitsEditor routing for community posts in the lazy modal chunk (measured 2026.5 KiB).
  // 2028 -> 2031: omnichain CommunitySettingsModal and Limited supply checkbox in the lazy modal chunk (measured 2029.3 KiB).
  allScripts: 2031 * KIB,
  largestChunk: 400 * KIB,
  // The pay review's project notice box and the overlapped chain icons on the activity filter measured
  // 20.0 KiB locally and just over it in Linux CI.
  styles: 20.5 * KIB,
}

const distDir = resolve(process.env.NEXT_DIST_DIR || '.next')
const appRoutesManifestPath = join(distDir, 'app-path-routes-manifest.json')
if (!existsSync(join(distDir, 'standalone', 'server.js')) || !existsSync(appRoutesManifestPath)) {
  throw new Error(`Missing standalone build under ${distDir}. Run \`npm run build:browser\` first.`)
}

const failures = []
const fail = message => failures.push(message)
const formatKiB = bytes => `${(bytes / KIB).toFixed(1)} KiB gzip`

function filesBelow(directory) {
  if (!existsSync(directory)) return []
  return readdirSync(directory).flatMap(name => {
    const path = join(directory, name)
    return statSync(path).isDirectory() ? filesBelow(path) : [path]
  })
}

const gzipSizes = new Map()
function gzipSize(asset) {
  const cached = gzipSizes.get(asset)
  if (cached !== undefined) return cached
  const path = join(distDir, asset)
  if (!existsSync(path)) throw new Error(`A page references a missing client asset: ${asset}`)
  const size = gzipSync(readFileSync(path)).byteLength
  gzipSizes.set(asset, size)
  return size
}

// `page.browsertest.tsx` routes compile only into the deterministic browser
// build and never ship; they need no budget and their own chunks don't count.
const appDirectory = resolve('src', 'app')
const proofRoutes = new Set(
  filesBelow(appDirectory)
    .filter(file => file.endsWith(`${sep}page.browsertest.tsx`))
    .map(file => `/${relative(appDirectory, dirname(file)).split(sep).join('/')}`),
)
const shippedRoutes = Object.entries(JSON.parse(readFileSync(appRoutesManifestPath, 'utf8')))
  .filter(([appPath]) => appPath.endsWith('/page'))
  .map(([, route]) => route)
  .filter(route => !proofRoutes.has(route))
  // Next's own fallback for a root-layout crash; nothing in src/app renders it.
  .filter(route => route !== '/_global-error')
const listed = new Set(routes.map(entry => entry.route))
for (const route of shippedRoutes) {
  if (!listed.has(route)) fail(`${route} is a shipped page with no rendered-HTML budget in this check`)
}

async function freePort() {
  const probe = createServer()
  await new Promise((done, reject) => {
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', done)
  })
  const { port } = probe.address()
  await new Promise(done => probe.close(done))
  return port
}

async function waitFor(url, child, label) {
  for (let attempt = 0; attempt < 600; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`${label} exited before it was ready (status ${child.exitCode})`)
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1_000) })
      if (response.status < 500) return
    } catch {
      // Not listening yet.
    }
    await new Promise(done => setTimeout(done, 100))
  }
  throw new Error(`${label} did not become ready at ${url}`)
}

const appPort = await freePort()
const appOrigin = `http://127.0.0.1:${appPort}`
const environment = { ...process.env, ...deterministicEnvironment(appPort) }
const children = []
const start = args => {
  const child = spawn(process.execPath, args, { env: environment, stdio: 'ignore' })
  children.push(child)
  return child
}
const measured = []
try {
  const fixture = start(['test/browser/fail-fast-service.mjs', '--port', String(fixturePort)])
  await waitFor(`${fixtureOrigin}/health`, fixture, 'Browser fixture')
  const app = start(['scripts/start-standalone.mjs'])
  await waitFor(`${appOrigin}/api/healthz`, app, 'App')

  for (const entry of routes) {
    const response = await fetch(new URL(entry.path, appOrigin), {
      redirect: 'manual',
      signal: AbortSignal.timeout(120_000),
    })
    const html = await response.text()
    if (response.status !== (entry.status ?? 200)) {
      fail(`${entry.path} answered ${response.status}, expected ${entry.status ?? 200}`)
      continue
    }
    if (entry.text && !html.includes(entry.text)) {
      fail(`${entry.path} did not render "${entry.text}"`)
      continue
    }
    if (html.includes(NOT_FOUND_DIGEST) !== !!entry.notFound) {
      fail(`${entry.path} ${entry.notFound ? 'did not render' : 'rendered'} the 404 page`)
      continue
    }
    if (html.includes(RENDER_ERROR)) {
      fail(`${entry.path} streamed a server render error`)
      continue
    }
    if (entry.kib === undefined) continue
    const assets = referencedChunks(html)
    if (!assets.length) {
      fail(`${entry.path} references no client JavaScript`)
      continue
    }
    measured.push({ ...entry, assets, size: assets.reduce((sum, asset) => sum + gzipSize(asset), 0) })
  }
} finally {
  for (const child of children) child.kill('SIGTERM')
}

process.stdout.write('Client JavaScript budgets (rendered HTML)\n')
for (const entry of measured) {
  const limit = entry.kib * KIB
  const marker = entry.size <= limit ? 'PASS' : 'FAIL'
  process.stdout.write(
    `${marker} ${entry.route.padEnd(22)} ${formatKiB(entry.size).padStart(15)} / ${formatKiB(limit)}  ${String(entry.assets.length).padStart(3)} chunks  ${entry.path}\n`,
  )
  if (entry.size > limit) fail(`${entry.route} loads ${formatKiB(entry.size)} (budget ${entry.kib} KiB)`)
}
const routeAssets = new Set(measured.flatMap(entry => entry.assets))
const eagerIn = files => measured.flatMap(entry => entry.assets.filter(asset => files.has(asset)).map(asset => `${entry.route} ${asset}`))

const proofOnly = asset =>
  [...proofRoutes].some(route => asset.startsWith(`static/chunks/app${route}/`)) && !routeAssets.has(asset)
const chunks = filesBelow(join(distDir, 'static', 'chunks'))
  .filter(path => path.endsWith('.js'))
  .map(path => relative(distDir, path).split(sep).join('/'))
  .filter(asset => !proofOnly(asset))
const sources = new Map(chunks.map(asset => [asset, readFileSync(join(distDir, asset), 'utf8')]))
const chunksWith = markers => new Set(chunks.filter(asset => markers.some(marker => sources.get(asset).includes(marker))))

const allScriptSize = chunks.reduce((sum, asset) => sum + gzipSize(asset), 0)
process.stdout.write(
  `${allScriptSize <= budgets.allScripts ? 'PASS' : 'FAIL'} all scripts    ${formatKiB(allScriptSize)} / ${formatKiB(budgets.allScripts)}\n`,
)
if (allScriptSize > budgets.allScripts) fail('aggregate client JavaScript exceeds budget')

const largest = chunks.map(asset => ({ asset, size: gzipSize(asset) })).sort((a, b) => b.size - a.size)[0]
process.stdout.write(
  `${largest.size <= budgets.largestChunk ? 'PASS' : 'FAIL'} largest chunk  ${formatKiB(largest.size)} / ${formatKiB(budgets.largestChunk)}\n`,
)
if (largest.size > budgets.largestChunk) fail(`largest client chunk exceeds budget (${largest.asset})`)

// Code that must stay off every route's first load. Markers are strings only
// that code can contain, never a display name our own source carries.
// test/browser/startup-downloads.spec.ts covers vendor wallet SDKs a page
// downloads after it loads, which its HTML can't show.
const lazyCode = [
  ['transaction review dialog', ['Raw transaction payload'], true],
  ['launch review details', ['Tokens are issued for the part of a sale that is split'], true],
  ['deployment diagnostic dialog', ['Read-only checks of the selected project'], true],
  ...vendorWallets.map(([label, markers]) => [label, markers, false]),
]
for (const [label, markers, required] of lazyCode) {
  const files = chunksWith(markers)
  if (!files.size) {
    if (required) fail(`${label} is missing from the production build`)
    continue
  }
  const eager = eagerIn(files)
  if (eager.length) fail(`${label} is eagerly loaded: ${eager.join(', ')}`)
  else process.stdout.write(`PASS ${label} is lazy-loaded\n`)
}

const styles = filesBelow(join(distDir, 'static', 'css')).filter(path => path.endsWith('.css'))
const styleSize = styles.reduce((sum, path) => sum + gzipSync(readFileSync(path)).byteLength, 0)
process.stdout.write(
  `${styleSize <= budgets.styles ? 'PASS' : 'FAIL'} all styles     ${formatKiB(styleSize)} / ${formatKiB(budgets.styles)}\n`,
)
if (styleSize > budgets.styles) fail('compiled CSS exceeds its budget')

for (const message of failures) process.stderr.write(`Client budget failed: ${message}\n`)
if (failures.length) process.exitCode = 1
