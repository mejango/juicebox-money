/**
 * What one client, and the expensive routes, may ask of this server.
 *
 * Nothing sits in front of the container but Railway's edge, which neither
 * caches nor rate limits here, so one crawler at about 15 req/s once made 93%
 * of all requests for hours. Every threshold lives in this module; the proxy
 * and the routes only call it.
 */

import { timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

/**
 * Requests one client may make at once. A project page view makes 9 to 16
 * requests the proxy sees (the document, link prefetches, API reads), so this
 * is about 15 page views landing together from one shared address.
 */
export const CLIENT_BURST = 240;

/**
 * Sustained requests per second per client. An open tab polls about 0.13
 * req/s, so this is about 30 idle tabs behind one address, or a fresh page
 * view every four seconds. It is roughly a quarter of the crawler's rate.
 */
export const CLIENT_REFILL_PER_SECOND = 4;

/** Buckets kept. The least recently seen client is dropped past this. */
export const MAX_TRACKED_CLIENTS = 10_000;

/** Project card renders in flight; each can hold a logo of up to 8 MB. */
export const OG_MAX_IN_FLIGHT = 8;

/** What a shed render tells the caller to wait. */
export const SHED_RETRY_AFTER_SECONDS = 5;

function secretEquals(expected: string | undefined, provided: string): boolean {
  const a = Buffer.from(expected?.trim() ?? "", "utf8");
  const b = Buffer.from(provided, "utf8");
  return a.length > 0 && a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Which trusted edge sent this request, told apart by the `X-Origin-Verify`
 * secret it carries. Each edge has its own secret because each reports the
 * client's address in its own header, and a client can forge the other's.
 */
function verifiedEdge(headers: Headers): "cloudflare" | "google" | null {
  const provided = headers.get("x-origin-verify")?.trim() ?? "";
  if (!provided) return null;
  if (secretEquals(process.env.CLOUDFLARE_ORIGIN_SECRET, provided)) return "cloudflare";
  if (secretEquals(process.env.GOOGLE_ORIGIN_SECRET, provided)) return "google";
  return null;
}

/**
 * The client's address as the trusted edge reports it, or null.
 *
 * When an edge sits in front of Railway and injects its `X-Origin-Verify`
 * secret, read the header that edge writes, so visitors behind one edge
 * location never share one bucket: `CF-Connecting-IP` from Cloudflare
 * (`CLOUDFLARE_ORIGIN_SECRET`), `X-Client-IP` from Google's load balancer
 * (`GOOGLE_ORIGIN_SECRET`). Only the last `X-Client-IP` value is Google's;
 * anything before it came from the client. Otherwise read `X-Real-IP` from
 * Railway's edge. `X-Forwarded-For` is never read. Null (local runs, the
 * container healthcheck, anything malformed) means "do not limit".
 */
export function clientKey(headers: Headers): string | null {
  const edge = verifiedEdge(headers);
  const raw =
    (edge === "cloudflare"
      ? headers.get("cf-connecting-ip")
      : edge === "google"
        ? headers.get("x-client-ip")?.split(",").at(-1)
        : null) ??
    headers.get("x-real-ip") ??
    "";
  const ip = raw.trim();
  return isIP(ip) ? ip.toLowerCase() : null;
}

type Bucket = { tokens: number; at: number };

// ponytail: one process. Each replica keeps its own buckets, so N replicas
// allow N times the rate; move this to a shared store or the edge if the
// service is ever scaled out. IPv6 is keyed per address, not per /64; Railway's
// edge is IPv4-only for this domain today.
const buckets = new Map<string, Bucket>();

/**
 * Spends one request from the client's bucket. Returns 0 when the request may
 * proceed, otherwise the whole seconds until the next one may.
 */
export function retryAfterSeconds(
  key: string,
  now: number = Date.now(),
  seen: Map<string, Bucket> = buckets,
): number {
  const last = seen.get(key);
  const tokens = last
    ? Math.min(
        CLIENT_BURST,
        last.tokens + (Math.max(0, now - last.at) / 1000) * CLIENT_REFILL_PER_SECOND,
      )
    : CLIENT_BURST;
  // Re-inserting keeps the Map ordered least recently seen first, which is
  // what the bound below evicts.
  seen.delete(key);
  if (seen.size >= MAX_TRACKED_CLIENTS) {
    const oldest = seen.keys().next();
    if (!oldest.done) seen.delete(oldest.value);
  }
  const allowed = tokens >= 1;
  seen.set(key, { tokens: allowed ? tokens - 1 : tokens, at: now });
  return allowed ? 0 : Math.ceil((1 - tokens) / CLIENT_REFILL_PER_SECOND);
}

/**
 * Runs at most `max` pieces of work at once and sheds the rest: `null` means
 * the work was not started. This bounds the work whatever number of addresses
 * the requests come from.
 *
 * A slot is held until the work has truly settled, so the work must finish
 * everything it starts before it resolves: an image response draws while its
 * body streams, and its body must be read inside the work. Nothing is timed
 * out or cancelled here, and an error from the work is thrown unchanged. The
 * one shortcut: a caller that has already gone is not started.
 */
export function createGate(max: number) {
  let inFlight = 0;
  return async function gate<T>(work: () => Promise<T>, caller?: AbortSignal): Promise<T | null> {
    if (inFlight >= max || caller?.aborted) return null;
    inFlight++;
    try {
      return await work();
    } finally {
      inFlight--;
    }
  };
}

/**
 * The answer for a request turned away: 429 for a client, 503 for a route.
 * Readable from any origin, so a public API's cross-origin caller sees the
 * status and the wait instead of a CORS failure. It carries nothing else.
 */
export function turnedAway(status: 429 | 503, retryAfter: number): Response {
  return new Response(status === 429 ? "Too many requests. Try again shortly.\n" : null, {
    status,
    headers: {
      "Retry-After": String(retryAfter),
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Expose-Headers": "Retry-After",
    },
  });
}

const ORIGIN_EXEMPT_PATH = /^(?:\/api\/healthz$|\/\.well-known\/acme-challenge\/)/;
const INTERNAL_IMAGE_ASSET_PATH = /^\/(?:_next\/static\/|assets\/)/;

/**
 * The proxy's first step: optional origin verification when behind an edge,
 * then the 429 for a client past its allowance, or null to carry on. This is
 * the only place that decides which paths are counted, so a proxy must not
 * narrow itself with a matcher. Everything is counted except hashed build
 * output under `/_next/static/`: pages, API routes, RSC requests, public files
 * and `/_next/image` all spend a request, whatever their shape.
 */
export function clientLimit(pathname: string, headers: Headers): Response | null {
  // Next.js's built-in `/_next/image` optimizer fetches local static assets
  // through `fetchInternalImage` using a `MockedRequest` with empty headers
  // (no `X-Origin-Verify` and no edge `X-Real-IP`). External requests through
  // Railway's edge always carry `X-Real-IP`, so direct origin bypasses stay 403.
  const isInternalImageAsset =
    INTERNAL_IMAGE_ASSET_PATH.test(pathname) &&
    !headers.has("x-real-ip") &&
    !headers.has("cf-connecting-ip");
  if (
    process.env.REQUIRE_CLOUDFLARE_ORIGIN === "true" &&
    (process.env.CLOUDFLARE_ORIGIN_SECRET?.trim() || process.env.GOOGLE_ORIGIN_SECRET?.trim()) &&
    !ORIGIN_EXEMPT_PATH.test(pathname) &&
    !isInternalImageAsset &&
    !verifiedEdge(headers)
  ) {
    return new Response("Forbidden\n", {
      status: 403,
      headers: { "Cache-Control": "no-store" },
    });
  }
  if (pathname.startsWith("/_next/static/")) return null;
  const client = clientKey(headers);
  const wait = client ? retryAfterSeconds(client) : 0;
  return wait ? turnedAway(429, wait) : null;
}
