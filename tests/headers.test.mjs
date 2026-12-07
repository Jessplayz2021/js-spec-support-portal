// The security headers: on every response, with the right values, and the same in public/_headers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { call, assertSecure } from './helpers.mjs';
import { assertNoNetwork } from './nonet.mjs';
import { CSP, SECURITY_HEADERS, secure } from '../lib/headers.mjs';
import { FakeD1, withSwitch } from './fake-d1.mjs';

const directives = new Map(CSP.split(';').map((d) => d.trim().split(/\s+/)).map(([name, ...values]) => [name, values]));

test('the CSP allows nothing inline, nothing foreign, and no framing', () => {
  assert.doesNotMatch(CSP, /unsafe-|data:|blob:|\*|http:|https:/, 'no unsafe-inline, unsafe-eval, wildcards or other origins');
  assert.deepEqual(directives.get('default-src'), ["'none'"]);
  for (const d of ['script-src', 'style-src', 'img-src', 'font-src', 'connect-src', 'form-action']) assert.deepEqual(directives.get(d), ["'self'"], d);
  for (const d of ['frame-ancestors', 'base-uri', 'object-src', 'frame-src']) assert.deepEqual(directives.get(d), ["'none'"], d);
  assert.deepEqual(directives.get('require-trusted-types-for'), ["'script'"]);
  assert.deepEqual(directives.get('trusted-types'), ["'none'"]);
});

test('HSTS is a year, for this name only, and the rest are as strict as they go', () => {
  assert.equal(SECURITY_HEADERS['strict-transport-security'], 'max-age=31536000');
  assert.equal(SECURITY_HEADERS['x-frame-options'], 'DENY');
  assert.equal(SECURITY_HEADERS['x-content-type-options'], 'nosniff');
  assert.equal(SECURITY_HEADERS['referrer-policy'], 'no-referrer');
  assert.equal(SECURITY_HEADERS['cache-control'], 'no-store');
  assert.equal(SECURITY_HEADERS['cross-origin-opener-policy'], 'same-origin');
  assert.match(SECURITY_HEADERS['permissions-policy'], /camera=\(\)/);
  assert.ok(Object.isFrozen(SECURITY_HEADERS));
});

test('every kind of response carries every header', async () => {
  const bare = new FakeD1();
  const cases = {
    'home': await call('/'),
    'stylesheet': await call('/app.css'),
    'HEAD': await call('/', { method: 'HEAD' }),
    '404': await call('/nope'),
    'api 404': await call('/api/x'),
    '405': await call('/', { method: 'POST' }),
    '421 host': await call('/', { host: 'evil.example' }),
    '421 http': await call('/', { scheme: 'http' }),
    'closed': await call('/', { db: withSwitch(1) }),
    'closed api': await call('/api/x', { db: withSwitch(1) }),
    'closed, unknown path': await call('/nope', { db: withSwitch(1) }),
    'no database': await call('/', { env: {} }),
    'no switches table': await call('/', { db: bare }),
  };
  for (const [what, { res }] of Object.entries(cases)) assertSecure(res, what);
});

test('secure() overrides a weaker header already on the response', async () => {
  const weak = new Response('x', { status: 200, headers: { 'content-security-policy': "default-src *; script-src 'unsafe-inline'", 'x-frame-options': 'ALLOWALL' } });
  const res = secure(weak);
  assertSecure(res, 'overridden');
  assert.equal(await res.text(), 'x');
  assert.equal(await secure(new Response('x'), 'HEAD').text(), '');
});

test('public/_headers says exactly the same, for every path', () => {
  const lines = fs.readFileSync(new URL('../public/_headers', import.meta.url), 'utf8').split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('#'));
  assert.equal(lines[0], '/*');
  const parsed = Object.fromEntries(lines.slice(1).map((l) => { const i = l.indexOf(':'); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; }));
  assert.deepEqual(parsed, { ...SECURITY_HEADERS });
});

test('public/_routes.json sends every request through the function', () => {
  const routes = JSON.parse(fs.readFileSync(new URL('../public/_routes.json', import.meta.url), 'utf8'));
  assert.deepEqual(routes, { version: 1, include: ['/*'], exclude: [] });
  assert.deepEqual(fs.readdirSync(new URL('../functions/', import.meta.url)), ['[[path]].js'], 'one way in');
  assert.deepEqual(fs.readdirSync(new URL('../public/', import.meta.url)).sort(), ['_headers', '_routes.json'], 'no static files to bypass the checks');
});

assertNoNetwork();
