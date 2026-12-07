// The whole portal, one request at a time. Runs the same under Cloudflare Pages Functions and
// under Node's test runner: it uses Web APIs only (Request, Response, URL, Headers).
//
// The order never changes:
//   1. The address. https and one of ALLOWED_HOSTS only, else 421. Nothing is read.
//   2. The kill switch, read from D1 on every request (lib/killswitch.mjs). Closed, or unreadable:
//      503 for everything, the closed page (or a JSON "closed" under /api/). Nothing else is read.
//   3. The route allowlist. Exact paths only; anything else is 404. B0 serves two: the holding
//      page and its stylesheet, both read-only (GET and HEAD; anything else is 405).
// Every response, errors included, goes through secure() for the security headers. A failure
// anywhere gives a plain 500 page that repeats nothing from the request.

import { ALLOWED_HOSTS } from './config.mjs';
import { portalState } from './killswitch.mjs';
import { secure } from './headers.mjs';
import { APP_CSS } from './assets.mjs';
import * as pages from './pages.mjs';

const HTML = 'text/html; charset=utf-8';
const JSON_TYPE = 'application/json; charset=utf-8';
const READ_METHODS = Object.freeze(['GET', 'HEAD']);

const html = (status, body, extra = {}) => new Response(body, { status, headers: { 'content-type': HTML, ...extra } });
const json = (status, value) => new Response(JSON.stringify(value), { status, headers: { 'content-type': JSON_TYPE } });

// The only paths the portal serves. Exact match on the pathname as URL parsing leaves it (dot
// segments resolved, percent-escapes left alone): no prefixes, no trailing-slash variants, no
// index.html, no case folding.
const ROUTES = new Map([
  ['/', () => html(200, pages.home())],
  ['/app.css', () => new Response(APP_CSS, { status: 200, headers: { 'content-type': 'text/css; charset=utf-8' } })],
]);
export const ROUTE_PATHS = Object.freeze([...ROUTES.keys()]);

export const CLOSED_JSON = Object.freeze({ error: 'closed', message: pages.CLOSED_TEXT });
export const NOT_FOUND_JSON = Object.freeze({ error: 'not-found' });

const isApi = (path) => path === '/api' || path.startsWith('/api/');

async function respond(request, env, method) {
  const url = new URL(request.url);
  if (url.protocol !== 'https:' || !ALLOWED_HOSTS.includes(url.host)) return html(421, pages.wrongAddress());
  const state = await portalState(env);
  if (!state.open) return isApi(url.pathname) ? json(503, CLOSED_JSON) : html(503, pages.closed(), { 'retry-after': '300' });
  const route = ROUTES.get(url.pathname);
  if (!route) return isApi(url.pathname) ? json(404, NOT_FOUND_JSON) : html(404, pages.notFound());
  if (!READ_METHODS.includes(method)) return html(405, pages.notAllowed(), { allow: READ_METHODS.join(', ') });
  return route();
}

/** Answer one request. Never throws: every outcome is a Response with the security headers. */
export async function handle(request, env) {
  let method = 'GET';
  try {
    method = String(request.method).toUpperCase();
    return secure(await respond(request, env, method), method);
  } catch {
    return secure(html(500, pages.broken()), method);
  }
}
