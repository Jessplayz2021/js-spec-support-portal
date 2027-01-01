import { assertNoNetwork } from './nonet.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { call, assertSecure, HOST, LIVE_HOST } from './helpers.mjs';
import { twoTenants } from './seed.mjs';
import { SWITCH_SQL } from '../lib/killswitch.mjs';
import { home, DEMO_TEXT } from '../lib/pages.mjs';
import { APP_CSS } from '../lib/assets.mjs';

test('only the demo host shows the customer preview, even with misleading headers', async () => {
  const headers = { 'x-forwarded-host': HOST, cookie: 'demo=1' };
  const live = await call('/?demo=true', { host: LIVE_HOST, headers });
  assert.equal(live.body, home());
  assert.equal((await call('/app.css', { host: LIVE_HOST, headers })).body, APP_CSS);
  for (const path of ['/', '/app.css']) {
    const demo = await call(path);
    assertSecure(demo.res);
    assert.match(demo.body, /preview/);
    const head = await call(path, { method: 'HEAD' });
    assert.equal(head.body, '');
    assert.deepEqual([...head.res.headers], [...demo.res.headers]);
    assert.equal((await call(path, { env: {} })).status, 503);
  }
});

test('the demo sees only the switch even with a full database and a requested account', async () => {
  const { db, B } = await twoTenants();
  db.sqlite.exec('UPDATE switches SET portal_off = 0');
  db.log.length = 0;
  const result = await call('/?tenant=' + B.id, { db, headers: { cookie: 'tenant=' + B.id } });
  assert.deepEqual(db.log.map(row => row.sql), [SWITCH_SQL]);
  assert.equal(result.body, (await call('/')).body);
  assert.doesNotMatch(result.body, /Demo Garage|@|\b[a-z]{2}_[a-f0-9]{32}|[a-f0-9]{64}/);
  db.sqlite.exec('UPDATE switches SET portal_off = 1');
  const closed = await call('/', { db });
  assert.equal(closed.status, 503);
  assert.doesNotMatch(closed.body, /Example Bakery|SUP-00/);
});

test('fictional dashboard is read-only with keyboard controls and an email fallback', async () => {
  const { body } = await call('/');
  for (const copy of [DEMO_TEXT, 'Example Bakery Ltd', 'No live updates', 'Email us as usual', 'Repairs can take longer']) {
    assert.ok(body.includes(copy), copy);
  }
  assert.doesNotMatch(body, /<form|<button|<script|<style|\sstyle=|\son[a-z]+=|\ssrc=/i);
  for (const [, target] of body.matchAll(/href="([^"]+)"/g)) {
    if (target !== '/app.css') {
      assert.ok(target.startsWith('#'));
      assert.ok(body.includes(`id="${target.slice(1)}"`));
    }
  }
  assert.match(body, /<legend[^>]*>Filter by request status/);
  assert.match(body, /All <b>3<\/b>/);
  assert.match(body, /Open <b>2<\/b>/);
  assert.match(body, /Resolved <b>1<\/b>/);
  assert.match(body, /<meter min="0" max="60" value="40" aria-label=/);
  assert.match(body, /Renews <time[^>]*>4 Nov 2026<\/time> · You pay/);
});

test('every update and quote is on the right ticket with UK times', async () => {
  const { body } = await call('/');
  const rows = [...body.matchAll(/<details class="ticket .*?<\/details>/gs)].map(m => m[0]);
  assert.equal(rows.length, 3);
  assert.match(rows[0], /SUP-0015.*18 Jun, 19:15.*17 Jun, 15:45.*Work is on hold.*v1.*£75\.00.*30 Jun 2026/s);
  assert.match(rows[0], /Sample quote only/);
  assert.match(rows[1], /SUP-0014.*In progress.*reproduced the overlap/s);
  assert.match(rows[2], /SUP-0012.*Resolved.*Saturday hours/s);
  assert.doesNotMatch(rows.slice(1).join(''), /gallery|£75/);
  assert.doesNotMatch(rows[0], /overlap|Saturday/);
});

assertNoNetwork();
