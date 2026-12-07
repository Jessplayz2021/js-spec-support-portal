// The skeleton: the address check, the route allowlist, methods, and what the pages contain.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { call, assertSecure, HOST, LIVE_HOST } from './helpers.mjs';
import { assertNoNetwork } from './nonet.mjs';
import { ROUTE_PATHS } from '../lib/app.mjs';
import { ALLOWED_HOSTS, DEMO } from '../lib/config.mjs';
import { DEMO_TEXT, escapeHtml } from '../lib/pages.mjs';
import { withSwitch } from './fake-d1.mjs';

test('B0 serves exactly two paths: the holding page and its stylesheet', async () => {
  assert.deepEqual([...ROUTE_PATHS], ['/', '/app.css']);
  const home = await call('/');
  assert.equal(home.status, 200);
  assert.equal(home.res.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.match(home.body, /Your support, in one place/);
  const css = await call('/app.css');
  assert.equal(css.status, 200);
  assert.equal(css.res.headers.get('content-type'), 'text/css; charset=utf-8');
  assert.doesNotMatch(css.body, /@import|url\(/, 'the stylesheet fetches nothing');
});

test('the real address works too, and both are on the allowlist', async () => {
  assert.deepEqual([...ALLOWED_HOSTS], [LIVE_HOST, HOST]);
  assert.equal((await call('/', { host: LIVE_HOST })).status, 200);
  assert.equal((await call('/', { host: 'SUPPORT.JSSPEC.UK' })).status, 200, 'host names are case-insensitive');
});

test('unknown paths are 404, and never fall through to a page', async () => {
  const paths = [
    '/index.html', '/APP.CSS', '/app.css/', '/app.css.map', '//', '/.%2e/x', '/%2F', '/%2e%2e%2fapp.css', '/admin', '/.git/config',
    '/functions/[[path]].js', '/lib/app.mjs', '/package.json', '/_headers', '/_routes.json', '/.env', '/health',
    '/a/b/c', '/%00', '/home', '/sign-in',
  ];
  for (const path of paths) {
    const { status, body, res } = await call(path);
    assert.equal(status, 404, path);
    assert.match(body, /Not found/, path);
    assertSecure(res, path);
  }
});

test('unknown /api paths are a JSON 404 (B0 has no API)', async () => {
  for (const path of ['/api', '/api/', '/api/tickets', '/api/../api/x']) {
    const { status, body, res } = await call(path);
    assert.equal(status, 404, path);
    assert.equal(res.headers.get('content-type'), 'application/json; charset=utf-8');
    assert.deepEqual(JSON.parse(body), { error: 'not-found' });
  }
});

test('the pages are read-only: anything but GET and HEAD is 405 with Allow', async () => {
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
    for (const path of ['/', '/app.css']) {
      const { status, res } = await call(path, { method });
      assert.equal(status, 405, `${method} ${path}`);
      assert.equal(res.headers.get('allow'), 'GET, HEAD');
      assertSecure(res, `${method} ${path}`);
    }
  }
  assert.equal((await call('/nope', { method: 'POST' })).status, 404, 'an unknown path is 404 whatever the method');
});

test('HEAD gets the same status and headers with no body', async () => {
  const head = await call('/', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.body, '');
  assertSecure(head.res, 'HEAD /');
  assert.equal((await call('/missing', { method: 'HEAD' })).status, 404);
});

test('any other address gets 421 and the database is never read', async () => {
  const hosts = [
    'evil.example', 'support.jsspec.uk.evil.example', 'jsspec.uk', 'services.jsspec.uk', 'js-spec-support-portal.pages.dev',
    `abc123.${HOST}`, `${LIVE_HOST}:8443`, `${HOST}:444`, '192.0.2.1', '[::1]', 'localhost:8788',
  ];
  for (const host of hosts) {
    const db = withSwitch(0);
    let result;
    try { result = await call('/', { host, db }); } catch { continue; } // a host the URL parser itself refuses
    assert.equal(result.status, 421, host);
    assert.match(result.body, /Wrong address/);
    assert.equal(db.prepared, 0, `${host}: nothing read`);
    assertSecure(result.res, host);
  }
});

test('plain http is refused on an allowed address too, without reading anything', async () => {
  const { status, db } = await call('/', { scheme: 'http' });
  assert.equal(status, 421);
  assert.equal(db.prepared, 0);
});

test('the DEMO banner is on every page, closed and error pages included', async () => {
  assert.equal(DEMO, true, 'demo only until the go-live gate');
  const cases = [
    await call('/'),
    await call('/nope'),
    await call('/', { method: 'POST' }),
    await call('/', { host: 'evil.example' }),
    await call('/', { db: withSwitch(1) }),
    await call('/', { env: {} }),
  ];
  for (const { body, status } of cases) assert.ok(body.includes(escapeHtml(DEMO_TEXT)), `banner on the ${status} page`);
});

test('no page carries a script, inline style, event attribute or anything from the request', async () => {
  const marker = 'zq<script>x</script>';
  const cases = [
    await call('/'),
    await call(`/${encodeURIComponent(marker)}`),
    await call(`/?q=${encodeURIComponent(marker)}`),
    await call('/', { method: 'DELETE' }),
    await call('/', { host: 'evil.example' }),
    await call('/x', { db: withSwitch(1) }),
    await call('/', { headers: { 'x-test': marker, referer: 'https://evil.example/zq' } }),
  ];
  for (const { body, status } of cases) {
    assert.doesNotMatch(body, /<script|<style|\sstyle=|\son[a-z]+=|javascript:/i, `status ${status}`);
    assert.doesNotMatch(body, /zq|evil/, `status ${status} repeats nothing from the request`);
  }
});

test('the closed and wrong-address pages link no stylesheet (they work with nothing else)', async () => {
  assert.doesNotMatch((await call('/', { db: withSwitch(1) })).body, /<link/);
  assert.doesNotMatch((await call('/', { host: 'evil.example' })).body, /<link/);
  assert.match((await call('/')).body, /<link rel="stylesheet" href="\/app.css">/);
});

test('escapeHtml turns every markup character into text', () => {
  assert.equal(escapeHtml(`<a href="x" onclick='y'>&</a>`), '&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&lt;/a&gt;');
});

test('a request the portal cannot even read is a plain 500 with the headers, never a throw', async () => {
  const { handle } = await import('../lib/app.mjs');
  const bad = { method: 'GET', get url() { throw new Error('boom zq'); } };
  const res = await handle(bad, { DB: withSwitch(0) });
  assert.equal(res.status, 500);
  assertSecure(res, '500');
  const body = await res.text();
  assert.match(body, /Something went wrong/);
  assert.doesNotMatch(body, /boom|zq/);
});

test('the Pages entry point hands every request to the app', async () => {
  const { onRequest } = await import('../functions/[[path]].js');
  const db = withSwitch(0);
  const res = await onRequest({ request: new Request(`https://${HOST}/`), env: { DB: db } });
  assert.equal(res.status, 200);
  assertSecure(res, 'entry point');
});

assertNoNetwork();
