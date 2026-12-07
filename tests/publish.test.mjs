// SUPPORT's publish (B2a): what a good one does, and every way a request is refused, failing
// closed: no key, a browser, the wrong type, too big, a bad or missing signature, a malformed
// message, an unknown field, out of time, an unknown tenant, an old or equal sequence, a reused
// nonce, the kill switch, a database behind the code. (tests/publish-attack.test.mjs: tenant
// against tenant, rollback and races. tests/tray.test.mjs: the tray endpoints.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertNoNetwork } from './nonet.mjs';
import { assertSecure, HOST, LIVE_HOST } from './helpers.mjs';
import { FakeD1, withSwitch } from './fake-d1.mjs';
import { T0 } from './seed.mjs';
import {
  KEYS, OTHER_KEYS, NOW, NOW_ISO, MINUTE, PUBLISH, TRAY, ACK, ROUTES, send, sign, encode, publishMsg,
  createMsg, fetchMsg, ackMsg, freshNonce, openTwoTenants, snapshotFor, everything, auditRows, viewOf, expectedView,
} from './support-helpers.mjs';
import { handle, API_ROUTE_PATHS } from '../lib/app.mjs';
import { SUPPORT_PUBLIC_KEY, SIGNED_WINDOW_MS } from '../lib/config.mjs';
import { SWITCH_SQL } from '../lib/killswitch.mjs';
import { MIGRATIONS } from '../lib/migrations.mjs';
import { createTenant, publishSnapshot, scoped, SupportRefused, QueryRefused } from '../lib/tenancy.mjs';
import { TABLES, fits } from '../lib/tables.mjs';
import { SNAPSHOT_LIMITS } from '../lib/snapshot.mjs';
import { PUBLISH_MAX_BYTES, TRAY_MAX_BYTES } from '../lib/support.mjs';
import { newId } from '../lib/ids.mjs';

const onlyTheSwitchWasRead = (db, what) => assert.deepEqual(db.log.map((l) => l.sql), [SWITCH_SQL], `${what}: nothing read but the kill switch`);

/** The same base64url text with the last character's lowest spare bit flipped: a lenient decoder
 *  reads it as the very same bytes, so only a canonical-only decoder tells the two apart. */
const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
function spareBitChanged(text) {
  const changed = text.slice(0, -1) + B64URL[B64URL.indexOf(text.at(-1)) ^ 1];
  assert.notEqual(changed, text);
  assert.deepEqual(Buffer.from(changed, 'base64url'), Buffer.from(text, 'base64url'), 'the same bytes to a lenient decoder');
  return changed;
}

test('the support endpoints are exactly three, alongside the two pages', () => {
  assert.deepEqual([...API_ROUTE_PATHS], [PUBLISH, TRAY, ACK]);
  assert.equal(SIGNED_WINDOW_MS, 5 * MINUTE);
});

test('a signed publish replaces the tenant\'s whole view in one go, and leaves the tray alone', async () => {
  const { db, A, B } = await openTwoTenants();
  const bBefore = everything(db);
  const snap = snapshotFor('Bakery', 'bakery.example');
  const r = await send(PUBLISH, publishMsg(A.id, 1, snap), { db });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json, { ok: true, tenant: A.id, seq: 1 });
  assert.equal(r.res.headers.get('content-type'), 'application/json; charset=utf-8');
  assertSecure(r.res, 'publish 200');
  assert.deepEqual(viewOf(db, A.id), expectedView(snap), 'exactly the snapshot: the old rows it left out are gone');
  const t = await A.q.tenant();
  assert.equal(t.snapshot_seq, 1);
  assert.equal(t.published_at, NOW_ISO);
  assert.equal(t.allowance_used_minutes, 45);
  assert.deepEqual((await A.q.list('tray')).map((x) => x.id), [A.ids.tray], 'the tray item survives a publish');
  assert.deepEqual(auditRows(db).at(-1), { actor: 'support', action: 'publish', result: 'ok', tenant_id: A.id, person_id: null, target: 'tenants', target_id: A.id, reason: null });
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM support_nonces').get().n, 1);
  for (const t2 of ['people', 'assets', 'tickets', 'ticket_events', 'quotes', 'tray']) {
    assert.deepEqual(everything(db)[t2].filter((row) => row.tenant_id === B.id), bBefore[t2].filter((row) => row.tenant_id === B.id), `${t2}: B untouched`);
  }
});

test('a later publish updates rows in place, adds new ones and removes the ones it leaves out', async () => {
  const { db, A } = await openTwoTenants();
  const first = snapshotFor('Bakery', 'bakery.example');
  assert.equal((await send(PUBLISH, publishMsg(A.id, 1, first), { db })).status, 200);
  const second = structuredClone(first);
  second.tickets[0].status = 'resolved';
  second.assets = [];
  second.ticket_events.push({ id: newId('ticket_events'), ticket_id: second.tickets[0].id, at: '2026-12-07T09:00:00.000Z', text: 'Fixed and checked on a phone.' });
  second.quotes = [];
  second.tickets.pop();
  second.people[1].name = 'Bakery Staff (renamed)';
  const r = await send(PUBLISH, publishMsg(A.id, 7, second), { db });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(viewOf(db, A.id), expectedView(second));
  assert.equal((await A.q.tenant()).snapshot_seq, 7, 'a gap in the sequence is fine: only older or equal is refused');
  const empty = { ...second, people: [], assets: [], tickets: [], ticket_events: [], quotes: [] };
  assert.equal((await send(PUBLISH, publishMsg(A.id, 8, empty), { db })).status, 200);
  assert.deepEqual(viewOf(db, A.id), { people: [], assets: [], tickets: [], ticket_events: [], quotes: [] }, 'an empty snapshot empties the view');
});

test('rows a publish keeps are updated in place, never removed and added again', async () => {
  const { db, A } = await openTwoTenants();
  const snap = snapshotFor('Bakery', 'bakery.example');
  assert.equal((await send(PUBLISH, publishMsg(A.id, 1, snap), { db })).status, 200);
  const rowid = () => db.sqlite.prepare('SELECT rowid AS r FROM people WHERE tenant_id = ? AND id = ?').get(A.id, snap.people[0].id).r;
  const first = rowid();
  snap.people[0].name = 'Bakery Owner (new name)';
  assert.equal((await send(PUBLISH, publishMsg(A.id, 2, snap), { db })).status, 200);
  assert.equal(rowid(), first, 'the same row (B3 hangs passkeys off it)');
  assert.equal((await A.q.get('people', snap.people[0].id)).name, 'Bakery Owner (new name)');
  // Swapping two people's emails in one snapshot works, and still in place (decision B2a-12).
  const swapped = structuredClone(snap);
  [swapped.people[0].email, swapped.people[1].email] = [snap.people[1].email, snap.people[0].email];
  const r = await send(PUBLISH, publishMsg(A.id, 3, swapped), { db });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(viewOf(db, A.id), expectedView(swapped));
  assert.equal(rowid(), first, 'still the same row');
});

test('a create makes the tenant with the id SUPPORT chose (sequence 1 only)', async () => {
  const { db } = await openTwoTenants();
  const snap = snapshotFor('Garage', 'garage.example');
  const msg = createMsg(null, snap);
  const r = await send(PUBLISH, msg, { db });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json, { ok: true, tenant: msg.tenant, seq: 1 });
  const q = scoped(db, msg.tenant);
  assert.equal((await q.tenant()).snapshot_seq, 1);
  assert.equal((await q.tenant()).name, 'Demo Garage');
  assert.deepEqual(viewOf(db, msg.tenant), expectedView(snap));
  assert.equal((await send(PUBLISH, publishMsg(msg.tenant, 2, snap), { db })).status, 200, 'then it publishes like any other');
  const before = everything(db);
  const cases = {
    'create with seq 2': createMsg(null, snap, { seq: 2 }),
    'create with seq 5': createMsg(null, snap, { seq: 5 }),
    'no tenant at all (the old way)': publishMsg(null, 1, snap),
    'no tenant, create': createMsg(null, snap, { tenant: null }),
    'create as a string': createMsg(null, snap, { create: 'true' }),
    'create as 1': createMsg(null, snap, { create: 1 }),
    'create left out': (() => { const m = createMsg(null, snap); delete m.create; return m; })(),
    'a person id to create': createMsg(newId('people'), snap),
    'a tenant id in capitals': createMsg(newId('tenants').toUpperCase(), snap),
  };
  for (const [what, m] of Object.entries(cases)) {
    const bad = await send(PUBLISH, m, { db });
    assert.deepEqual([bad.status, bad.json], [400, { error: 'invalid' }], what);
  }
  assert.deepEqual(everything(db).tenants, before.tenants, 'no tenant made');
});

test('a create for an id that exists is 409 exists, however it is retried, and never overwrites', async () => {
  const { db, B } = await openTwoTenants();
  const snap = snapshotFor('Garage', 'garage.example');
  const msg = createMsg(null, snap);
  assert.equal((await send(PUBLISH, msg, { db })).status, 200);
  const mine = viewOf(db, msg.tenant);
  const tenantsBefore = everything(db).tenants;
  // The answer was lost; SUPPORT sends it again with a fresh nonce (and a fresh signature).
  for (const retry of [createMsg(msg.tenant, snap), createMsg(msg.tenant, snapshotFor('Garage', 'garage.example'))]) {
    db.log.length = 0;
    const r = await send(PUBLISH, retry, { db });
    assert.deepEqual([r.status, r.json], [409, { error: 'exists' }]);
    assert.ok(!db.log.some((l) => /^INSERT INTO tenants|^UPDATE tenants|^DELETE FROM (people|tickets)|^INSERT INTO (people|tickets)/.test(l.sql)), 'no write even tried');
  }
  assert.deepEqual(everything(db).tenants, tenantsBefore, 'no second tenant, and the first unchanged');
  assert.deepEqual(viewOf(db, msg.tenant), mine);
  assert.deepEqual(auditRows(db).at(-1), { actor: 'support', action: 'publish', result: 'refused', tenant_id: msg.tenant, person_id: null, target: 'tenants', target_id: msg.tenant, reason: 'exists' });
  // Another customer's id, by mistake: refused the same, and theirs is byte for byte the same.
  const theirs = everything(db);
  const r = await send(PUBLISH, createMsg(B.id, snapshotFor('Bakery', 'bakery.example')), { db });
  assert.deepEqual([r.status, r.json], [409, { error: 'exists' }]);
  const after = everything(db);
  for (const t of ['tenants', 'people', 'assets', 'tickets', 'ticket_events', 'quotes', 'tray', 'support_nonces']) assert.deepEqual(after[t], theirs[t], t);
  // And the database refuses it by itself, should the read ever miss it (a race).
  await assert.rejects(
    publishSnapshot(db, { tenantId: B.id, create: true, seq: 1, nonce: freshNonce(), at: NOW_ISO, snapshot: snapshotFor('Bakery', 'bakery.example') }),
    (err) => err instanceof SupportRefused && err.reason === 'exists' && err.status === 409,
  );
  const last = everything(db);
  for (const t of ['tenants', 'people', 'assets', 'tickets', 'ticket_events', 'quotes', 'tray', 'support_nonces']) assert.deepEqual(last[t], theirs[t], t);
});

test('the support endpoints are POST only: anything else is a JSON 405 that reads nothing', async () => {
  for (const path of ROUTES) {
    for (const method of ['GET', 'HEAD', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      const db = withSwitch(0);
      const r = await send(path, null, { db, method, body: new Uint8Array(0) });
      assert.equal(r.status, 405, `${method} ${path}`);
      assert.equal(r.res.headers.get('allow'), 'POST');
      assertSecure(r.res, `${method} ${path}`);
      if (method !== 'HEAD') assert.deepEqual(r.json, { error: 'not-allowed' });
      onlyTheSwitchWasRead(db, `${method} ${path}`);
    }
  }
  for (const path of ['/api/support', '/api/support/', '/api/support/publish/', '/api/support/PUBLISH', '/api/support/tray/ack/', '/api/support/tray/x', '/api/support/publish.json']) {
    const db = withSwitch(0);
    const r = await send(path, publishMsg(null, 1, {}), { db });
    assert.deepEqual([r.status, r.json], [404, { error: 'not-found' }], path);
    onlyTheSwitchWasRead(db, path);
  }
});

test('as shipped there is no key, so every support endpoint is 503 not-ready and nothing is read', async () => {
  assert.equal(SUPPORT_PUBLIC_KEY, null, 'B2b sets the real public key, in a reviewed pull request');
  const { db, A } = await openTwoTenants();
  const before = everything(db);
  const msgs = { [PUBLISH]: publishMsg(A.id, 1, snapshotFor('Bakery', 'bakery.example')), [TRAY]: fetchMsg(A.id), [ACK]: ackMsg(A.id, [A.ids.tray]) };
  const badKeys = [null, '', 'abc', KEYS.publicKey + 'A', KEYS.publicKey.slice(1), `${KEYS.publicKey.slice(0, 42)}=`, `+${KEYS.publicKey.slice(1)}`, 42, { k: KEYS.publicKey }, spareBitChanged(KEYS.publicKey)];
  for (const path of ROUTES) {
    for (const supportKey of badKeys) {
      db.log.length = 0;
      const r = await send(path, msgs[path], { db, supportKey });
      assert.deepEqual([r.status, r.json], [503, { error: 'not-ready' }], `${path} key ${String(supportKey)}`);
      onlyTheSwitchWasRead(db, path);
    }
    // With no deps at all, as the Pages entry point calls it: the key in lib/config.mjs (none).
    const bytes = encode(msgs[path]);
    const req = new Request(`https://${HOST}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-support-signature': await sign(bytes) }, body: bytes });
    assert.equal((await handle(req, { DB: db })).status, 503);
    const { onRequest } = await import('../functions/[[path]].js');
    const req2 = new Request(`https://${HOST}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-support-signature': await sign(bytes) }, body: bytes });
    const viaPages = await onRequest({ request: req2, env: { DB: db }, data: { supportKey: KEYS.publicKey }, params: { supportKey: KEYS.publicKey } });
    assert.equal(viaPages.status, 503, 'the Pages entry point never hands over a test key');
  }
  assert.deepEqual(everything(db), before, 'nothing changed');
});

test('a missing or bad signature is 401 before the database is touched, and leaves no trace', async () => {
  const { db, A } = await openTwoTenants();
  const before = everything(db);
  const msg = publishMsg(A.id, 1, snapshotFor('Bakery', 'bakery.example'));
  const bytes = encode(msg);
  const good = await sign(bytes);
  const altered = encode({ ...msg, seq: 2 });
  const flipped = new Uint8Array(bytes);
  flipped[flipped.length - 2] ^= 1;
  const cases = {
    'no signature': { signature: null },
    'empty': { signature: '' },
    'padding': { signature: `${good}==` },
    'standard base64': { signature: good.replace(/-/g, '+').replace(/_/g, '/').replace(/^./, '+') },
    'one short': { signature: good.slice(1) },
    'one long': { signature: `${good}A` },
    'the last character\'s spare bits changed (the same bytes, spelt another way)': { signature: spareBitChanged(good) },
    'all zero': { signature: 'A'.repeat(86) },
    'signed by another key': { signature: await sign(bytes, OTHER_KEYS.privateKey) },
    'right key, another message': { signature: await sign(altered) },
    'one byte of the body changed': { body: flipped, signature: good },
    'a space added to the body': { body: new Uint8Array([...bytes, 32]), signature: good },
    'the body re-encoded with spaces': { body: new TextEncoder().encode(JSON.stringify(msg, null, 1)), signature: good },
    'checked against another public key': { signature: good, supportKey: OTHER_KEYS.publicKey },
  };
  for (const [what, opts] of Object.entries(cases)) {
    db.log.length = 0;
    const r = await send(PUBLISH, msg, { db, ...opts });
    assert.deepEqual([r.status, r.json], [401, { error: 'bad-signature' }], what);
    assertSecure(r.res, what);
    onlyTheSwitchWasRead(db, what);
  }
  for (const path of [TRAY, ACK]) {
    db.log.length = 0;
    const m = path === TRAY ? fetchMsg(A.id) : ackMsg(A.id, [A.ids.tray]);
    const r = await send(path, m, { db, privateKey: OTHER_KEYS.privateKey });
    assert.deepEqual([r.status, r.json], [401, { error: 'bad-signature' }], path);
    onlyTheSwitchWasRead(db, path);
  }
  assert.deepEqual(everything(db), before, 'not even an audit row: unsigned requests leave no trace');
});

test('anything but JSON is 415, before the body is read', async () => {
  const { db, A } = await openTwoTenants();
  const before = everything(db);
  const msg = publishMsg(A.id, 1, snapshotFor('Bakery', 'bakery.example'));
  for (const contentType of [null, '', 'text/plain', 'text/json', 'application/jsonx', 'application/json5', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', 'application/json; charset=latin1', 'application/ld+json', 'application/json, text/plain']) {
    db.log.length = 0;
    const r = await send(PUBLISH, msg, { db, contentType });
    assert.deepEqual([r.status, r.json], [415, { error: 'wrong-type' }], String(contentType));
    onlyTheSwitchWasRead(db, String(contentType));
  }
  assert.deepEqual(everything(db), before);
  let seq = 1;
  for (const contentType of ['application/json; charset=utf-8', 'Application/JSON', 'application/json;charset=UTF-8']) {
    const r = await send(PUBLISH, publishMsg(A.id, seq, snapshotFor('Bakery', 'bakery.example')), { db, contentType });
    seq += 1;
    assert.equal(r.status, 200, contentType);
  }
});

test('a body over the cap is 413, with or without a Content-Length, and nothing is read', async () => {
  const { db, A } = await openTwoTenants();
  const before = everything(db);
  const pad = (msg, size) => {
    const text = JSON.stringify(msg);
    return new TextEncoder().encode(text + ' '.repeat(size - text.length));
  };
  const cases = [
    [PUBLISH, pad(publishMsg(A.id, 1, snapshotFor('Bakery', 'bakery.example')), PUBLISH_MAX_BYTES + 1)],
    [TRAY, pad(fetchMsg(A.id), TRAY_MAX_BYTES + 1)],
    [ACK, pad(ackMsg(A.id, [A.ids.tray]), TRAY_MAX_BYTES + 1)],
  ];
  for (const [path, body] of cases) {
    db.log.length = 0;
    const signature = await sign(body);
    const r = await send(path, null, { db, body, signature, headers: { 'content-length': String(body.length) } });
    assert.deepEqual([r.status, r.json], [413, { error: 'too-large' }], `${path} with a length`);
    onlyTheSwitchWasRead(db, path);
    // Streamed, so there is no Content-Length to go by: the reader stops at the cap.
    db.log.length = 0;
    let pulled = 0;
    const stream = new ReadableStream({
      pull(controller) {
        if (pulled >= body.length) { controller.close(); return; }
        controller.enqueue(body.slice(pulled, pulled + 4096));
        pulled += 4096;
      },
    });
    const req = new Request(`https://${HOST}${path}`, { method: 'POST', body: stream, duplex: 'half', headers: { 'content-type': 'application/json', 'x-support-signature': signature } });
    assert.equal(req.headers.get('content-length'), null);
    const res = await handle(req, { DB: db }, { supportKey: KEYS.publicKey, now: () => NOW });
    assert.deepEqual([res.status, await res.json()], [413, { error: 'too-large' }], `${path} streamed`);
    assertSecure(res, `${path} streamed 413`);
    onlyTheSwitchWasRead(db, `${path} streamed`);
  }
  assert.deepEqual(everything(db), before);
});

test('a browser can never call them: any Origin header is 403', async () => {
  const { db, A } = await openTwoTenants();
  const before = everything(db);
  for (const origin of [`https://${HOST}`, `https://${LIVE_HOST}`, 'https://evil.example', 'null', '']) {
    for (const path of ROUTES) {
      db.log.length = 0;
      const m = path === PUBLISH ? publishMsg(A.id, 1, snapshotFor('Bakery', 'bakery.example')) : path === TRAY ? fetchMsg(A.id) : ackMsg(A.id, [A.ids.tray]);
      const r = await send(path, m, { db, headers: { origin } });
      assert.deepEqual([r.status, r.json], [403, { error: 'not-allowed' }], `${path} origin ${origin}`);
      assert.equal(r.res.headers.get('access-control-allow-origin'), null, 'no CORS, ever');
      onlyTheSwitchWasRead(db, origin);
    }
  }
  assert.deepEqual(everything(db), before);
});

test('a signed message must be exactly right for its route and this portal, else 400 (audited)', async () => {
  const { db, A } = await openTwoTenants();
  const snap = snapshotFor('Bakery', 'bakery.example');
  const good = publishMsg(A.id, 1, snap);
  const without = (key) => { const m = { ...good }; delete m[key]; return m; };
  const cases = {
    'an extra field': { ...good, priority: 'P0' },
    'tenant_id beside tenant': { ...good, tenant_id: A.id },
    'no nonce': without('nonce'),
    'no seq': without('seq'),
    'no portal': without('portal'),
    'v 2': { ...good, v: 2 },
    'v "1"': { ...good, v: '1' },
    'the tray kind on the publish route': { ...good, kind: 'tray-fetch' },
    'kind in capitals': { ...good, kind: 'PUBLISH' },
    'signed for the live address': { ...good, portal: LIVE_HOST },
    'portal in capitals': { ...good, portal: HOST.toUpperCase() },
    'portal with a port': { ...good, portal: `${HOST}:443` },
    'time without milliseconds': { ...good, at: '2026-12-07T10:00:00Z' },
    'time as a number': { ...good, at: NOW },
    'time that is not a date': { ...good, at: '2026-13-45T10:00:00.000Z' },
    'time on 31 February': { ...good, at: '2026-02-31T10:00:00.000Z' },
    'time at 24:00 (the next midnight, spelt another way)': { ...good, at: '2026-12-06T24:00:00.000Z' },
    'time in month 99': { ...good, at: '2026-99-99T10:00:00.000Z' },
    'no tenant on a publish that is not a create': { ...good, tenant: null },
    'create missing': without('create'),
    'create as null': { ...good, create: null },
    'nonce in capitals': { ...good, nonce: freshNonce().toUpperCase() },
    'nonce too short': { ...good, nonce: 'ab'.repeat(15) },
    'nonce as a number': { ...good, nonce: 12345 },
    'tenant malformed': { ...good, tenant: 'tn_123' },
    'a person id as tenant': { ...good, tenant: A.ids.people },
    'seq 0': { ...good, seq: 0 },
    'seq -1': { ...good, seq: -1 },
    'seq 1.5': { ...good, seq: 1.5 },
    'seq "2"': { ...good, seq: '2' },
    'seq past safe integers': { ...good, seq: 2 ** 53 },
  };
  const raw = {
    'not JSON': new TextEncoder().encode('{"v":1,'),
    'a JSON array': encode([good]),
    'a JSON string': encode('publish'),
    'not UTF-8': new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]),
    'a __proto__ field': new TextEncoder().encode(JSON.stringify(good).replace('{', '{"__proto__":{"x":1},')),
  };
  const before = everything(db);
  let n = 0;
  for (const [what, msg] of [...Object.entries(cases), ...Object.entries(raw).map(([w, b]) => [w, b])]) {
    const opts = msg instanceof Uint8Array ? { body: msg } : {};
    const r = await send(PUBLISH, msg instanceof Uint8Array ? null : msg, { db, ...opts });
    assert.deepEqual([r.status, r.json], [400, { error: 'invalid' }], what);
    n += 1;
  }
  const after = everything(db);
  for (const t of ['tenants', 'people', 'assets', 'tickets', 'ticket_events', 'quotes', 'tray', 'support_nonces']) assert.deepEqual(after[t], before[t], `${t} unchanged`);
  const refusals = auditRows(db).slice(before.audit.length);
  assert.equal(refusals.length, n, 'each signed refusal is audited');
  for (const row of refusals) assert.deepEqual(row, { actor: 'support', action: 'publish', result: 'refused', tenant_id: null, person_id: null, target: 'tenants', target_id: null, reason: 'invalid' });
});

test('an unknown or misplaced field anywhere in the snapshot refuses the whole publish', async () => {
  const { db, A, B } = await openTwoTenants();
  const base = snapshotFor('Bakery', 'bakery.example');
  const edit = (fn) => { const s = structuredClone(base); fn(s); return s; };
  const cases = {
    'no snapshot at all': null,
    'a snapshot that is a list': [],
    'a seventh table': edit((s) => { s.tray = []; }),
    'the audit': edit((s) => { s.audit = []; }),
    'a table missing': edit((s) => { delete s.quotes; }),
    'a table that is not a list': edit((s) => { s.people = {}; }),
    'tenant_id on the tenant': edit((s) => { s.tenant.tenant_id = A.id; }),
    'id on the tenant': edit((s) => { s.tenant.id = B.id; }),
    'the sequence on the tenant': edit((s) => { s.tenant.snapshot_seq = 99; }),
    'tenant_id on a row': edit((s) => { s.tickets[0].tenant_id = B.id; }),
    'an internal priority': edit((s) => { s.tickets[0].priority = 'P0'; }),
    'an internal note': edit((s) => { s.ticket_events[0].internal_note = 'x'; }),
    'a password': edit((s) => { s.people[0].password = 'x'; }),
    'imported_at (tray only)': edit((s) => { s.tickets[0].imported_at = T0; }),
    'a required column missing': edit((s) => { delete s.tickets[0].title; }),
    'a status that does not exist': edit((s) => { s.tickets[0].status = 'escalated'; }),
    'a role that does not exist': edit((s) => { s.people[0].role = 'admin'; }),
    'no tenant name': edit((s) => { s.tenant.name = ''; }),
    'a wrong kind of id': edit((s) => { s.assets[0].id = newId('tickets'); }),
    'a malformed id': edit((s) => { s.assets[0].id = 'as_1'; }),
    'no id': edit((s) => { delete s.assets[0].id; }),
    'the same id twice': edit((s) => { s.assets.push({ ...s.assets[0], name: 'other.example' }); }),
    'the same email twice': edit((s) => { s.people[1].email = s.people[0].email; }),
    'the same ticket reference twice': edit((s) => { s.tickets[1].ref = s.tickets[0].ref; }),
    'a timeline entry for a ticket not in the snapshot': edit((s) => { s.ticket_events[0].ticket_id = newId('tickets'); }),
    'a timeline entry for the other tenant\'s ticket': edit((s) => { s.ticket_events[0].ticket_id = B.ids.tickets; }),
    'a quote for the other tenant\'s ticket': edit((s) => { s.quotes[0].ticket_id = B.ids.ticket2; }),
    'a row that is a list': edit((s) => { s.people[0] = ['x']; }),
    'a float price': edit((s) => { s.quotes[0].price_pence = 10.5; }),
    'a lone surrogate in a title': edit((s) => { s.tickets[0].title = 'Bakery \ud800 page'; }),
    'a lone low surrogate in a timeline entry': edit((s) => { s.ticket_events[0].text = 'Bakery: done \udc00'; }),
    'a lone surrogate in an email': edit((s) => { s.people[0].email = 'owner\ud83d@bakery.example'; }),
    'a lone surrogate in the tenant name': edit((s) => { s.tenant.name = 'Example Bakery \udfff'; }),
    'created on 31 February': edit((s) => { s.people[0].created_at = '2026-02-31T09:00:00.000Z'; }),
    'updated at 24:00': edit((s) => { s.tickets[0].updated_at = '2026-12-01T24:00:00.000Z'; }),
    'updated at 24:00 without milliseconds': edit((s) => { s.tickets[0].updated_at = '2026-12-01T24:00:00Z'; }),
    'a timeline entry at minute 60': edit((s) => { s.ticket_events[0].at = '2026-12-01T09:60:00.000Z'; }),
    'renewing on 2026-99-99': edit((s) => { s.assets[0].renews_on = '2026-99-99'; }),
    'renewing on 30 February': edit((s) => { s.assets[0].renews_on = '2027-02-30'; }),
    'valid until 29 February in a year without one': edit((s) => { s.quotes[0].valid_until = '2027-02-29'; }),
    'an allowance for month 13': edit((s) => { s.tenant.allowance_month = '2026-13'; }),
    'an allowance for month 00': edit((s) => { s.tenant.allowance_month = '2026-00'; }),
    'one person too many': edit((s) => { for (let i = 0; i <= SNAPSHOT_LIMITS.people; i += 1) s.people.push({ id: newId('people'), name: `P${i}`, email: `p${i}@bakery.example`, role: 'staff', created_at: T0 }); }),
  };
  const before = everything(db);
  for (const [what, snapshot] of Object.entries(cases)) {
    const r = await send(PUBLISH, publishMsg(A.id, 1, snapshot), { db });
    assert.deepEqual([r.status, r.json], [400, { error: 'invalid' }], what);
  }
  const after = everything(db);
  for (const t of ['tenants', 'people', 'assets', 'tickets', 'ticket_events', 'quotes', 'tray', 'support_nonces']) assert.deepEqual(after[t], before[t], `${t} unchanged`);
  assert.ok(auditRows(db).slice(before.audit.length).every((r) => r.reason === 'invalid' && r.tenant_id === A.id && r.result === 'refused'));
});

test('text must be well-formed and dates real, for a publish and for the query helper alike', async () => {
  const { tickets, people, assets } = TABLES;
  assert.equal(fits(tickets.title, 'Bakery \ud800 page'), false, 'a lone high surrogate');
  assert.equal(fits(tickets.title, 'Bakery \udc00 page'), false, 'a lone low surrogate');
  assert.equal(fits(tickets.title, 'Bakery cakes \ud83c\udf70'), true, 'a whole pair (an emoji) is fine');
  for (const ok of ['2028-02-29T00:00:00.000Z', '2026-12-31T23:59:59.999Z', '2026-12-07T10:00:00Z', '0001-01-01T00:00:00.000Z']) assert.equal(fits(people.created_at, ok), true, ok);
  for (const bad of ['2027-02-29T00:00:00.000Z', '2026-04-31T10:00:00.000Z', '2026-12-07T24:00:00.000Z', '2026-12-07T23:59:60.000Z', '2026-00-10T10:00:00.000Z']) assert.equal(fits(people.created_at, bad), false, bad);
  for (const ok of ['2028-02-29', '2026-12-31']) assert.equal(fits(assets.renews_on, ok), true, ok);
  for (const bad of ['2027-02-29', '2026-06-31', '2026-99-99', '2026-12-00']) assert.equal(fits(assets.renews_on, bad), false, bad);
  const { A } = await openTwoTenants();
  await assert.rejects(A.q.update('tickets', A.ids.tickets, { title: 'Bakery \ud800' }), QueryRefused);
  await assert.rejects(A.q.update('tickets', A.ids.tickets, { updated_at: '2026-02-31T09:00:00.000Z' }), QueryRefused);
});

test('out of time is 401 expired: more than 5 minutes either way', async () => {
  const { db, A } = await openTwoTenants();
  const snap = snapshotFor('Bakery', 'bakery.example');
  const before = everything(db);
  for (const offset of [-(5 * MINUTE + 1), 5 * MINUTE + 1, -60 * MINUTE, 24 * 60 * MINUTE]) {
    const r = await send(PUBLISH, publishMsg(A.id, 1, snap, { at: new Date(NOW + offset).toISOString() }), { db });
    assert.deepEqual([r.status, r.json], [401, { error: 'expired' }], `offset ${offset}`);
  }
  const after = everything(db);
  for (const t of ['tenants', 'people', 'tickets', 'support_nonces']) assert.deepEqual(after[t], before[t]);
  assert.deepEqual(auditRows(db).slice(-1)[0].reason, 'expired');
  let seq = 1;
  for (const offset of [-5 * MINUTE, 5 * MINUTE, 0]) {
    const r = await send(PUBLISH, publishMsg(A.id, seq, snap, { at: new Date(NOW + offset).toISOString() }), { db });
    assert.equal(r.status, 200, `offset ${offset} is just inside`);
    seq += 1;
  }
});

test('an unknown tenant is 404 on every route, and nothing is made for it', async () => {
  const { db } = await openTwoTenants();
  const nobody = newId('tenants');
  const before = everything(db);
  const cases = [[PUBLISH, publishMsg(nobody, 1, snapshotFor('Bakery', 'bakery.example'))], [TRAY, fetchMsg(nobody)], [ACK, ackMsg(nobody, [newId('tray')])]];
  for (const [path, msg] of cases) {
    const r = await send(path, msg, { db });
    assert.deepEqual([r.status, r.json], [404, { error: 'not-found' }], path);
  }
  const after = everything(db);
  for (const t of ['tenants', 'people', 'assets', 'tickets', 'ticket_events', 'quotes', 'tray', 'support_nonces']) assert.deepEqual(after[t], before[t], t);
});

test('an older or equal sequence is 409, refused before any write is even tried', async () => {
  const { db, A } = await openTwoTenants();
  const snap = snapshotFor('Bakery', 'bakery.example');
  assert.equal((await send(PUBLISH, publishMsg(A.id, 5, snap), { db })).status, 200);
  const before = everything(db);
  for (const seq of [5, 4, 1]) {
    db.log.length = 0;
    const r = await send(PUBLISH, publishMsg(A.id, seq, snapshotFor('Bakery', 'bakery.example')), { db });
    assert.deepEqual([r.status, r.json], [409, { error: 'old-sequence' }], `seq ${seq}`);
    // (The read before it looks at support_nonces, so that a replay says replayed; it writes nothing.)
    assert.ok(!db.log.some((l) => /^INSERT INTO support_nonces|^UPDATE|^DELETE|^INSERT INTO (tenants|people|tickets)/.test(l.sql)), `seq ${seq}: no write attempted`);
  }
  const after = everything(db);
  for (const t of ['tenants', 'people', 'assets', 'tickets', 'ticket_events', 'quotes', 'support_nonces']) assert.deepEqual(after[t], before[t], t);
  assert.deepEqual(auditRows(db).slice(-3).map((r) => [r.result, r.reason, r.tenant_id]), Array(3).fill(['refused', 'old-sequence', A.id]));
});

test('the database refuses an older or equal sequence by itself too (the trigger)', async () => {
  const { db, A } = await openTwoTenants();
  const snap = snapshotFor('Bakery', 'bakery.example');
  await publishSnapshot(db, { tenantId: A.id, seq: 3, nonce: freshNonce(), at: NOW_ISO, snapshot: snap });
  const before = everything(db);
  for (const seq of [3, 2]) {
    await assert.rejects(
      publishSnapshot(db, { tenantId: A.id, seq, nonce: freshNonce(), at: NOW_ISO, snapshot: snapshotFor('Bakery', 'bakery.example') }),
      (err) => err instanceof SupportRefused && err.reason === 'old-sequence' && err.status === 409,
      `seq ${seq}`,
    );
  }
  assert.deepEqual(everything(db), before, 'nothing at all changed');
  assert.throws(() => db.sqlite.prepare('UPDATE tenants SET snapshot_seq = 3 WHERE id = ?').run(A.id), /old sequence/, 'not even by hand');
});

test('a nonce works once: reused on any route, with any sequence, it is 409 replayed', async () => {
  const { db, A } = await openTwoTenants();
  const snap = snapshotFor('Bakery', 'bakery.example');
  const nonce = freshNonce();
  assert.equal((await send(PUBLISH, publishMsg(A.id, 1, snap, { nonce }), { db })).status, 200);
  const before = everything(db);
  const again = [
    [PUBLISH, publishMsg(A.id, 2, snapshotFor('Bakery', 'bakery.example'), { nonce })],
    [PUBLISH, createMsg(null, snapshotFor('Garage', 'garage.example'), { nonce })],
    [TRAY, fetchMsg(A.id, { nonce })],
    [ACK, ackMsg(A.id, [A.ids.tray], { nonce })],
  ];
  for (const [path, msg] of again) {
    const r = await send(path, msg, { db });
    assert.deepEqual([r.status, r.json], [409, { error: 'replayed' }], path);
  }
  const after = everything(db);
  for (const t of ['tenants', 'people', 'assets', 'tickets', 'ticket_events', 'quotes', 'tray', 'support_nonces']) assert.deepEqual(after[t], before[t], t);
  assert.equal((await A.q.tenant()).snapshot_seq, 1);
});

test('the very same request sent twice is refused the second time, as replayed', async () => {
  const { db, A } = await openTwoTenants();
  const msg = publishMsg(A.id, 1, snapshotFor('Bakery', 'bakery.example'));
  assert.equal((await send(PUBLISH, msg, { db })).status, 200);
  const second = await send(PUBLISH, msg, { db });
  assert.deepEqual([second.status, second.json], [409, { error: 'replayed' }], 'replayed, not old-sequence: the nonce is checked first');
  assert.deepEqual(auditRows(db).at(-1).reason, 'replayed');
  // Even once the customer is gone, a replay is still a replay.
  db.sqlite.prepare('DELETE FROM tenants WHERE id = ?').run(A.id);
  assert.deepEqual((await send(PUBLISH, msg, { db })).json, { error: 'replayed' });
  const create = createMsg(null, snapshotFor('Garage', 'garage.example'));
  const made = await send(PUBLISH, create, { db });
  assert.equal(made.status, 200);
  const tenants = db.sqlite.prepare('SELECT COUNT(*) AS n FROM tenants').get().n;
  assert.deepEqual((await send(PUBLISH, create, { db })).json, { error: 'replayed' }, 'a creation replayed makes no second tenant');
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM tenants').get().n, tenants);
});

test('a captured message sent again and again is audited once, not every time', async () => {
  const { db, A } = await openTwoTenants();
  const msg = publishMsg(A.id, 1, snapshotFor('Bakery', 'bakery.example'));
  assert.equal((await send(PUBLISH, msg, { db })).status, 200);
  const n0 = auditRows(db).length;
  for (let i = 0; i < 5; i += 1) assert.equal((await send(PUBLISH, msg, { db })).json.error, 'replayed');
  for (let i = 0; i < 5; i += 1) assert.equal((await send(PUBLISH, msg, { db, now: NOW + 60 * MINUTE })).json.error, 'expired');
  const added = auditRows(db).slice(n0);
  assert.equal(added.length, 1, '10 replays, 1 audit row');
  assert.deepEqual([added[0].result, added[0].reason], ['refused', 'replayed']);
  // The same for a malformed signed message, on every route.
  for (const [path, bad] of [[PUBLISH, { ...publishMsg(A.id, 2, msg.snapshot), extra: 1 }], [TRAY, { ...fetchMsg(A.id), extra: 1 }], [ACK, ackMsg(A.id, [A.ids.tray, A.ids.tray])]]) {
    const n1 = auditRows(db).length;
    for (let i = 0; i < 10; i += 1) assert.equal((await send(path, bad, { db })).status, 400);
    assert.equal(auditRows(db).length - n1, 1, `${path}: once`);
  }
  // A different refused message is still audited, and so is the first replay after the clear-out.
  const n2 = auditRows(db).length;
  assert.equal((await send(PUBLISH, publishMsg(A.id, 1, msg.snapshot), { db })).json.error, 'old-sequence');
  assert.equal(auditRows(db).length - n2, 1);
  const later = NOW + 16 * MINUTE;
  assert.equal((await send(TRAY, fetchMsg(A.id, { at: new Date(later).toISOString() }), { db, now: later })).status, 200, 'a good request clears old fingerprints');
  const n3 = auditRows(db).length;
  assert.equal((await send(PUBLISH, msg, { db, now: later })).json.error, 'expired');
  assert.equal((await send(PUBLISH, msg, { db, now: later })).json.error, 'expired');
  assert.equal(auditRows(db).length - n3, 1, 'once per 15 minutes at most');
});

test('old nonces are cleared after 15 minutes, and never sooner', async () => {
  const { db, A } = await openTwoTenants();
  const insert = db.sqlite.prepare('INSERT INTO support_nonces (nonce, tenant_id, seen_at) VALUES (?, ?, ?)');
  const old = freshNonce();
  const recent = freshNonce();
  insert.run(old, A.id, new Date(NOW - 16 * MINUTE).toISOString());
  insert.run(recent, A.id, new Date(NOW - 14 * MINUTE).toISOString());
  assert.equal((await send(TRAY, fetchMsg(A.id), { db })).status, 200);
  const left = db.sqlite.prepare('SELECT nonce FROM support_nonces').all().map((r) => r.nonce);
  assert.ok(!left.includes(old), 'the 16-minute-old nonce is gone');
  assert.ok(left.includes(recent), 'the 14-minute-old nonce is kept');
  assert.deepEqual((await send(TRAY, fetchMsg(A.id, { nonce: recent }), { db })).json, { error: 'replayed' });
});

test('with the kill switch on, or unreadable, every support endpoint is 503 closed and reads nothing else', async () => {
  const { db, A } = await openTwoTenants();
  db.sqlite.exec('UPDATE switches SET portal_off = 1');
  const before = everything(db);
  const msgs = [[PUBLISH, publishMsg(A.id, 1, snapshotFor('Bakery', 'bakery.example'))], [TRAY, fetchMsg(A.id)], [ACK, ackMsg(A.id, [A.ids.tray])]];
  for (const [path, msg] of msgs) {
    db.log.length = 0;
    const r = await send(path, msg, { db });
    assert.equal(r.status, 503, path);
    assert.equal(r.json.error, 'closed');
    assertSecure(r.res, `${path} closed`);
    onlyTheSwitchWasRead(db, path);
    for (const env of [{}, { DB: new FakeD1() }, { DB: withSwitch(null) }, { DB: withSwitch('0') }]) {
      const r2 = await send(path, msg, { env });
      assert.equal(r2.status, 503, `${path} unreadable switch`);
      assert.equal(r2.json.error, 'closed');
    }
  }
  assert.deepEqual(everything(db), before);
});

test('a database behind the code (0002 not pasted yet) is 503 not-ready, and nothing changes', async () => {
  const db = new FakeD1();
  db.sqlite.exec(MIGRATIONS[0].sql);
  db.sqlite.exec('UPDATE switches SET portal_off = 0');
  const a = await createTenant(db, { name: 'Example Bakery Ltd' });
  const before = everything(db);
  for (const [path, msg] of [[PUBLISH, publishMsg(a, 1, snapshotFor('Bakery', 'bakery.example'))], [TRAY, fetchMsg(a)], [ACK, ackMsg(a, [newId('tray')])]]) {
    const r = await send(path, msg, { db });
    assert.deepEqual([r.status, r.json], [503, { error: 'not-ready' }], path);
  }
  assert.deepEqual(everything(db), before);
});

test('every answer is fixed JSON with the security headers, and repeats nothing from the request', async () => {
  const { db, A } = await openTwoTenants();
  const marker = 'zq-marker';
  const snap = snapshotFor('Bakery', 'bakery.example');
  snap.tickets[0].title = `${marker} <script>`;
  const results = [
    await send(PUBLISH, publishMsg(A.id, 1, snap), { db }),
    await send(PUBLISH, { ...publishMsg(A.id, 2, snap), extra: marker }, { db }),
    await send(PUBLISH, publishMsg(A.id, 3, { ...snap, [marker]: [] }), { db }),
    await send(PUBLISH, publishMsg(A.id, 1, snap), { db }),
    await send(PUBLISH, publishMsg(A.id, 2, snap), { db, signature: marker }),
    await send(PUBLISH, publishMsg(A.id, 2, snap), { db, contentType: `text/${marker}` }),
    await send(PUBLISH, publishMsg(A.id, 2, snap), { db, headers: { origin: `https://${marker}.example` } }),
    await send(`${PUBLISH}?${marker}`, publishMsg(A.id, 2, snap), { db, method: 'PUT' }),
    await send(PUBLISH, publishMsg(A.id, 2, snap, { at: '2020-01-01T00:00:00.000Z' }), { db }),
    await send(PUBLISH, publishMsg(newId('tenants'), 2, snap), { db }),
  ];
  const codes = new Set(['invalid', 'old-sequence', 'bad-signature', 'wrong-type', 'not-allowed', 'expired', 'not-found']);
  for (const r of results) {
    assertSecure(r.res, `status ${r.status}`);
    assert.equal(r.res.headers.get('content-type'), 'application/json; charset=utf-8');
    assert.doesNotMatch(r.text, /zq|script/, `status ${r.status} repeats nothing`);
    if (r.status !== 200) assert.ok(codes.has(r.json.error) && Object.keys(r.json).length === 1, r.text);
  }
});

test('a database failure is a plain JSON 500 that names nothing', async () => {
  const { db, A } = await openTwoTenants();
  db.failWith((sql) => { if (/^SELECT MAX\(version\)/.test(sql)) return; if (/FROM tenants WHERE id/.test(sql)) throw new Error('D1_ERROR: disk zq on fire'); });
  const r = await send(PUBLISH, publishMsg(A.id, 1, snapshotFor('Bakery', 'bakery.example')), { db });
  assert.deepEqual([r.status, r.json], [500, { error: 'failed' }]);
  assertSecure(r.res, '500');
});

assertNoNetwork();
