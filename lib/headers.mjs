// The security headers on every response the portal sends: pages, the stylesheet, refusals,
// errors and the closed page alike. lib/app.mjs passes every response through secure(), and
// public/_headers repeats the same list for anything Cloudflare might serve without us
// (tests/headers.test.mjs keeps the two identical).
//
// - CSP: nothing from anywhere but the portal itself; no inline script or style, no eval, no
//   plugins, no <base>, no framing. Trusted Types are required with no policy allowed, so even a
//   future bug that writes a string into the page as HTML is blocked by the browser.
// - HSTS: one year, this exact name only (no includeSubDomains: other jsspec.uk names are not
//   ours to decide here, and no preload).
// - No referrer, no sniffing, no framing (old browsers too), a separate browsing context group,
//   same-origin resources only, no powerful browser features, never cached, never indexed.

export const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "font-src 'self'",
  "connect-src 'self'",
  "manifest-src 'self'",
  "form-action 'self'",
  "base-uri 'none'",
  "object-src 'none'",
  "frame-src 'none'",
  "frame-ancestors 'none'",
  "require-trusted-types-for 'script'",
  "trusted-types 'none'",
  'upgrade-insecure-requests',
].join('; ');

export const SECURITY_HEADERS = Object.freeze({
  'content-security-policy': CSP,
  'strict-transport-security': 'max-age=31536000',
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'permissions-policy': 'accelerometer=(), browsing-topics=(), camera=(), display-capture=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'origin-agent-cluster': '?1',
  'cache-control': 'no-store',
  'x-robots-tag': 'noindex, nofollow',
});

/** A copy of the response with every security header set (overriding any already there).
 *  A HEAD request gets the same status and headers with no body. */
export function secure(response, method = 'GET') {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) headers.set(name, value);
  return new Response(method === 'HEAD' ? null : response.body, { status: response.status, headers });
}
