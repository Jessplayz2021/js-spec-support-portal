// The whole portal, one request at a time. Runs the same under Cloudflare Pages Functions and
// under Node's test runner: it uses Web APIs only (Request, Response, URL, Headers).
//
// The order never changes:
//   1. The address. https and one of ALLOWED_HOSTS only, else 421. Nothing is read.
//   2. The kill switch, read from D1 on every request (lib/killswitch.mjs). Closed, or unreadable:
//      503 for everything, the closed page (or a JSON "closed" under /api/). Nothing else is read.
//   3. The route allowlist. Exact paths only; anything else is 404. The pages: the demo or holding page
//      and its stylesheet, read-only (GET and HEAD; anything else is 405). SUPPORT's endpoints
//      (B2a, lib/support.mjs): POST only (anything else is 405, as JSON), signed, JSON.
// Every response, errors included, goes through secure() for the security headers. A failure
// anywhere gives a plain 500 page that repeats nothing from the request.

import { DEMO, ALLOWED_HOSTS } from './config.mjs';
import { portalState } from './killswitch.mjs';
import { secure } from './headers.mjs';
import { APP_CSS } from './assets.mjs';
import { demoPage } from './demo.mjs';
import { DEMO_CSS } from './demo-style.mjs';
import * as pages from './pages.mjs';
import { SUPPORT_ROUTES, handleSupport } from './support.mjs';

const HTML = 'text/html; charset=utf-8';
const JSON_TYPE = 'application/json; charset=utf-8';
const READ_METHODS = Object.freeze(['GET', 'HEAD']);

const html = (status, body, extra = {}) => new Response(body, { status, headers: { 'content-type': HTML, ...extra } });
const json = (status, value) => new Response(JSON.stringify(value), { status, headers: { 'content-type': JSON_TYPE } });

// The only paths the portal serves. Exact match on the pathname as URL parsing leaves it (dot
// segments resolved, percent-escapes left alone): no prefixes, no trailing-slash variants, no
// index.html, no case folding.
const ROUTES = new Map([
  ['/', (demo) => html(200, demo ? demoPage() : pages.home())],
  ['/app.css', (demo) => new Response(demo ? APP_CSS + DEMO_CSS : APP_CSS, { status: 200, headers: { 'content-type': 'text/css; charset=utf-8' } })],
]);
export const ROUTE_PATHS = Object.freeze([...ROUTES.keys()]);

// SUPPORT's endpoints, the same exact-match rule. POST only: each is signed by SUPPORT and
// answers in JSON (lib/support.mjs).
const API_ROUTES = new Map(Object.entries(SUPPORT_ROUTES));
export const API_ROUTE_PATHS = Object.freeze([...API_ROUTES.keys()]);
const API_METHODS = Object.freeze(['POST']);

export const CLOSED_JSON = Object.freeze({ error: 'closed', message: pages.CLOSED_TEXT });
export const NOT_FOUND_JSON = Object.freeze({ error: 'not-found' });
export const NOT_ALLOWED_JSON = Object.freeze({ error: 'not-allowed' });
export const FAILED_JSON = Object.freeze({ error: 'failed' });

const isApi = (path) => path === '/api' || path.startsWith('/api/');

async function respond(request, env, method, deps) {
  const url = new URL(request.url);
  if (url.protocol !== 'https:' || !ALLOWED_HOSTS.includes(url.host)) return html(421, pages.wrongAddress());
  const state = await portalState(env);
  if (!state.open) return isApi(url.pathname) ? json(503, CLOSED_JSON) : html(503, pages.closed(), { 'retry-after': '300' });
  const api = API_ROUTES.get(url.pathname);
  if (api) {
    if (!API_METHODS.includes(method)) return new Response(JSON.stringify(NOT_ALLOWED_JSON), { status: 405, headers: { 'content-type': JSON_TYPE, allow: API_METHODS.join(', ') } });
    return handleSupport(api, request, env, url, deps).catch(() => json(500, FAILED_JSON));
  }
  const route = ROUTES.get(url.pathname);
  if (!route) return isApi(url.pathname) ? json(404, NOT_FOUND_JSON) : html(404, pages.notFound());
  if (!READ_METHODS.includes(method)) return html(405, pages.notAllowed(), { allow: READ_METHODS.join(', ') });
  // Never give the preview the request, database, session or any customer record.
  return route(DEMO && url.host === 'js-spec-support-portal-demo.pages.dev');
}

/** Answer one request. Never throws: every outcome is a Response with the security headers.
 *  deps is for tests only (SUPPORT's public key and the clock, lib/support.mjs): the Pages entry
 *  point passes just the request and env, so the key in lib/config.mjs and the real clock apply. */
export async function handle(request, env, deps = {}) {
  let method = 'GET';
  try {
    method = String(request.method).toUpperCase();
    return secure(await respond(request, env, method, deps), method);
  } catch {
    return secure(html(500, pages.broken()), method);
  }
}
