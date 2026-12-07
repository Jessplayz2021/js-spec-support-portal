// The kill switch: read from D1 on every request, open only on an exact 0, closed on anything else.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { call, assertSecure } from './helpers.mjs';
import { assertNoNetwork } from './nonet.mjs';
import { portalState, SWITCH_SQL, SWITCH_TIMEOUT_MS } from '../lib/killswitch.mjs';
import { CLOSED_TEXT } from '../lib/pages.mjs';
import { FakeD1, withSwitch } from './fake-d1.mjs';

async function assertClosed(opts, what) {
  for (const path of ['/', '/app.css', '/nope', '/index.html']) {
    const { status, body, res } = await call(path, opts());
    assert.equal(status, 503, `${what}: ${path}`);
    assert.equal(res.headers.get('content-type'), 'text/html; charset=utf-8', `${what}: ${path}`);
    assert.equal(res.headers.get('retry-after'), '300');
    assert.match(body, /The portal is closed for now/, `${what}: ${path}`);
    assert.match(body, /Please email us as usual/);
    assertSecure(res, `${what}: ${path}`);
  }
  const api = await call('/api/tickets', opts());
  assert.equal(api.status, 503, `${what}: api`);
  assert.deepEqual(JSON.parse(api.body), { error: 'closed', message: CLOSED_TEXT });
  const post = await call('/', { ...opts(), method: 'POST' });
  assert.equal(post.status, 503, `${what}: a write is closed too, before the method is even looked at`);
}

test('switch off (portal_off = 0): the portal is open', async () => {
  assert.deepEqual(await portalState({ DB: withSwitch(0) }), { open: true, reason: 'open' });
  assert.equal((await call('/', { db: withSwitch(0) })).status, 200);
});

test('switch on (portal_off = 1): every page is the closed page, the API says closed', async () => {
  assert.deepEqual(await portalState({ DB: withSwitch(1) }), { open: false, reason: 'switched-off' });
  await assertClosed(() => ({ db: withSwitch(1) }), 'switched off');
});

test('unreadable means closed: no database, no table, no row, a failing or broken read', async () => {
  const failing = () => { const db = withSwitch(0); db.failWith(() => { throw new Error('D1_ERROR: network'); }); return db; };
  const cases = {
    'no-database': [() => ({ env: {} }), () => ({})],
    'no-database (env missing)': [() => ({ env: { DB: null } }), () => ({ DB: null })],
    'no-database (not a D1)': [() => ({ env: { DB: {} } }), () => ({ DB: { first: () => ({ portal_off: 0 }) } })],
    'unreadable (no table yet)': [() => ({ db: new FakeD1() }), () => ({ DB: new FakeD1() })],
    'no-switch (no row)': [() => ({ db: withSwitch() }), () => ({ DB: withSwitch() })],
    'unreadable (read fails)': [() => ({ db: failing() }), () => ({ DB: failing() })],
    'unreadable (prepare throws)': [() => ({ env: { DB: { prepare() { throw new Error('x'); } } } }), () => ({ DB: { prepare() { throw new Error('x'); } } })],
    'unreadable (first is not a function)': [() => ({ env: { DB: { prepare: () => ({}) } } }), () => ({ DB: { prepare: () => ({}) } })],
    'no-switch (first gives undefined)': [() => ({ env: { DB: { prepare: () => ({ first: async () => undefined }) } } }), () => ({ DB: { prepare: () => ({ first: async () => undefined }) } })],
    'unreadable (env getter throws)': [() => ({ env: { get DB() { throw new Error('x'); } } }), () => ({ get DB() { throw new Error('x'); } })],
  };
  for (const [what, [opts, env]] of Object.entries(cases)) {
    const state = await portalState(env());
    assert.equal(state.open, false, what);
    assert.equal(state.reason, what.split(' ')[0], what);
    await assertClosed(opts, what);
  }
});

test('only the number 0 opens it: null, strings, booleans and other numbers keep it closed', async () => {
  for (const value of [null, '0', '', 'off', 2, -1, 0.5, 1.0e-9, 'false']) {
    const state = await portalState({ DB: withSwitch(value) });
    assert.equal(state.open, false, JSON.stringify(value));
    assert.equal((await call('/', { db: withSwitch(value) })).status, 503, JSON.stringify(value));
  }
  assert.equal((await portalState({ DB: withSwitch(1) })).reason, 'switched-off');
  assert.equal((await portalState({ DB: withSwitch('0') })).reason, 'bad-value');
  const fakeTrue = { prepare: () => ({ first: async () => ({ portal_off: false }) }) };
  assert.equal((await portalState({ DB: fakeTrue })).open, false, 'false is not 0');
  const noColumn = { prepare: () => ({ first: async () => ({ off: 0 }) }) };
  assert.equal((await portalState({ DB: noColumn })).open, false, 'a row without portal_off');
});

test('a database that never answers: closed after the timeout, not hung', async () => {
  const db = withSwitch(0);
  db.hang();
  const started = Date.now();
  const state = await portalState({ DB: db }, { timeoutMs: 30 });
  assert.deepEqual(state, { open: false, reason: 'timeout' });
  assert.ok(Date.now() - started < 1000);
  assert.ok(SWITCH_TIMEOUT_MS > 0 && SWITCH_TIMEOUT_MS <= 5000, 'the real timeout is short');
});

test('a hung database closes the real request path too (default timeout)', { timeout: SWITCH_TIMEOUT_MS + 5000 }, async () => {
  const db = withSwitch(0);
  db.hang();
  const { status, body } = await call('/', { db });
  assert.equal(status, 503);
  assert.match(body, /closed for now/);
});

test('a read that fails late, after the timeout, changes nothing and throws nowhere', async () => {
  let reject;
  const late = { prepare: () => ({ first: () => new Promise((_, r) => { reject = r; }) }) };
  assert.deepEqual(await portalState({ DB: late }, { timeoutMs: 10 }), { open: false, reason: 'timeout' });
  reject(new Error('too late'));
  await new Promise((r) => setTimeout(r, 10));
});

test('read on every request, nothing cached: flipping it takes effect on the very next request', async () => {
  const db = withSwitch(0);
  const flip = (v) => db.sqlite.prepare('UPDATE switches SET portal_off = ? WHERE id = 1').run(v);
  assert.equal((await call('/', { db })).status, 200);
  flip(1);
  assert.equal((await call('/', { db })).status, 503);
  flip(0);
  assert.equal((await call('/', { db })).status, 200);
  db.sqlite.exec('DROP TABLE switches');
  assert.equal((await call('/', { db })).status, 503, 'the table vanishing closes it');
  const reads = db.log.filter((s) => s.sql === SWITCH_SQL).length;
  assert.equal(reads, 4, 'one read per request');
});

test('the switch is the only thing a request reads, open or closed', async () => {
  for (const off of [0, 1]) {
    const db = withSwitch(off);
    await call('/', { db });
    await call('/nope', { db });
    await call('/api/x', { db });
    assert.deepEqual(db.log.map((s) => s.sql), [SWITCH_SQL, SWITCH_SQL, SWITCH_SQL], `portal_off = ${off}`);
  }
});

assertNoNetwork();
