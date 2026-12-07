// The tray endpoints (B2a): SUPPORT fetches what customers sent, and confirms what it has. They
// hand over only what the design allows: this tenant's unconfirmed submissions, the fields a
// customer sent and nothing else (no other tenant, no internal field, no audit, no person's
// details, no tenant_id). A confirmation marks items and keeps them; all or nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertNoNetwork } from './nonet.mjs';
import { assertSecure } from './helpers.mjs';
import { T0, rowsOf } from './seed.mjs';
import { NOW_ISO, TRAY, ACK, send, fetchMsg, ackMsg, openTwoTenants, everything, auditRows } from './support-helpers.mjs';
import { TRAY_FIELDS, TRAY_FETCH_LIMIT, TRAY_ACK_LIMIT } from '../lib/tenancy.mjs';
import { newId } from '../lib/ids.mjs';

test('a fetch hands over exactly what the customer sent, for that tenant only', async () => {
  const t = await openTwoTenants();
  assert.deepEqual([...TRAY_FIELDS], ['id', 'person_id', 'kind', 'ticket_id', 'quote_id', 'body', 'decision', 'submitted_at']);
  for (const [me, other] of [[t.A, t.B], [t.B, t.A]]) {
    await me.q.insert('tray', { person_id: me.ids.people, kind: 'quote-decision', quote_id: me.ids.quotes, decision: 'accept', submitted_at: '2026-12-02T09:00:00.000Z' });
    const r = await send(TRAY, fetchMsg(me.id), { db: t.db });
    assert.equal(r.status, 200, r.text);
    assertSecure(r.res, 'tray fetch');
    assert.equal(r.res.headers.get('content-type'), 'application/json; charset=utf-8');
    assert.deepEqual(Object.keys(r.json).sort(), ['items', 'more', 'ok', 'tenant']);
    assert.equal(r.json.tenant, me.id);
    assert.equal(r.json.more, false);
    const mine = (await me.q.list('tray', { order: 'submitted_at' })).map(({ imported_at: _, ...row }) => row);
    assert.deepEqual(r.json.items, mine, 'every one of mine, with the allowed fields only');
    for (const item of r.json.items) assert.deepEqual(Object.keys(item), [...TRAY_FIELDS]);
    for (const id of Object.values(other.ids)) assert.ok(!r.text.includes(id), 'none of the other tenant\'s ids');
    assert.ok(!r.text.includes(other.id));
    assert.doesNotMatch(r.text, /tenant_id|imported_at|owner@|Owner|support_nonces|"actor"/, 'no internal field, no person\'s details, no audit');
  }
  assert.deepEqual(auditRows(t.db).slice(-1)[0], { actor: 'support', action: 'fetch', result: 'ok', tenant_id: t.B.id, person_id: null, target: 'tray', target_id: null, reason: null });
});

test('a fetch changes nothing but its own nonce and audit entry', async () => {
  const t = await openTwoTenants();
  const before = everything(t.db);
  assert.equal((await send(TRAY, fetchMsg(t.A.id), { db: t.db })).status, 200);
  const after = everything(t.db);
  for (const table of ['tenants', 'people', 'assets', 'tickets', 'ticket_events', 'quotes', 'tray']) assert.deepEqual(after[table], before[table], table);
  assert.equal(after.support_nonces.length, before.support_nonces.length + 1);
  assert.equal(after.audit.length, before.audit.length + 1);
});

test('confirmed items are not handed out again, and stay in the portal (retention is B7)', async () => {
  const t = await openTwoTenants();
  const first = await send(TRAY, fetchMsg(t.A.id), { db: t.db });
  const ids = first.json.items.map((i) => i.id);
  const r = await send(ACK, ackMsg(t.A.id, ids), { db: t.db });
  assert.deepEqual([r.status, r.json], [200, { ok: true, tenant: t.A.id, confirmed: 1 }]);
  assertSecure(r.res, 'ack');
  assert.equal((await t.A.q.get('tray', ids[0])).imported_at, NOW_ISO);
  assert.deepEqual((await send(TRAY, fetchMsg(t.A.id), { db: t.db })).json.items, [], 'not handed out again');
  // Confirming again (SUPPORT retrying) is fine, keeps the first time, and says it changed nothing.
  const later = '2026-12-07T10:03:00.000Z';
  const again = await send(ACK, ackMsg(t.A.id, ids, { at: later }), { db: t.db, now: Date.parse(later) });
  assert.deepEqual([again.status, again.json], [200, { ok: true, tenant: t.A.id, confirmed: 0 }], 'confirmed counts the items this request changed');
  assert.equal((await t.A.q.get('tray', ids[0])).imported_at, NOW_ISO);
  assert.equal((await t.B.q.get('tray', t.B.ids.tray)).imported_at, null, 'B\'s item untouched');
  assert.deepEqual(auditRows(t.db).at(-1), { actor: 'support', action: 'update', result: 'ok', tenant_id: t.A.id, person_id: null, target: 'tray', target_id: null, reason: null });
  // One already confirmed and one new: one changed.
  const fresh = await t.A.q.insert('tray', { person_id: t.A.ids.people, kind: 'reply', ticket_id: t.A.ids.tickets, body: 'Bakery: thanks', submitted_at: T0 });
  const mixed = await send(ACK, ackMsg(t.A.id, [ids[0], fresh.id]), { db: t.db });
  assert.deepEqual(mixed.json, { ok: true, tenant: t.A.id, confirmed: 1 });
  assert.equal((await t.A.q.get('tray', ids[0])).imported_at, NOW_ISO);
  assert.equal((await t.A.q.get('tray', fresh.id)).imported_at, NOW_ISO);
});

test('the all-or-nothing check runs inside the transaction: an item removed meanwhile stops the whole confirmation', async () => {
  const t = await openTwoTenants();
  const mine = await t.A.q.insert('tray', { person_id: t.A.ids.people, kind: 'ticket', body: 'Bakery: the oven page is down', submitted_at: T0 });
  const original = t.db.batch.bind(t.db);
  // Just before the transaction runs, one of the listed items goes (as retention or an erase might).
  t.db.batch = async (statements) => {
    t.db.sqlite.prepare('DELETE FROM tray WHERE tenant_id = ? AND id = ?').run(t.A.id, t.A.ids.tray);
    return original(statements);
  };
  const before = everything(t.db);
  const r = await send(ACK, ackMsg(t.A.id, [mine.id, t.A.ids.tray]), { db: t.db });
  t.db.batch = original;
  assert.deepEqual([r.status, r.json], [404, { error: 'not-found' }]);
  assert.equal((await t.A.q.get('tray', mine.id)).imported_at, null, 'not even the item that is still there');
  assert.deepEqual(everything(t.db).support_nonces, before.support_nonces, 'and the nonce is not used up');
});

test('one tenant cannot confirm the other\'s items: all or nothing, exactly like a made-up id', async () => {
  const t = await openTwoTenants();
  const mine = await t.A.q.insert('tray', { person_id: t.A.ids.people, kind: 'ticket', body: 'Bakery: the oven page is down', submitted_at: T0 });
  for (const items of [[t.B.ids.tray], [mine.id, t.B.ids.tray], [newId('tray')], [mine.id, newId('tray')]]) {
    const before = everything(t.db);
    const r = await send(ACK, ackMsg(t.A.id, items), { db: t.db });
    assert.deepEqual([r.status, r.json], [404, { error: 'not-found' }], items.join(','));
    const after = everything(t.db);
    for (const table of ['tray', 'support_nonces']) assert.deepEqual(after[table], before[table], 'nothing confirmed, not even mine');
  }
  assert.deepEqual(rowsOf(t.db, t.B.id).tray.map((r) => r.imported_at), [null]);
});

test('a confirmation must list well-formed tray ids, 1 to 200, each once', async () => {
  const t = await openTwoTenants();
  const before = everything(t.db);
  const cases = {
    'none': [],
    'too many': Array.from({ length: TRAY_ACK_LIMIT + 1 }, () => newId('tray')),
    'twice': [t.A.ids.tray, t.A.ids.tray],
    'a ticket id': [t.A.ids.tickets],
    'malformed': ['tr_1'],
    'a number': [1],
    'null': [null],
    'not a list': t.A.ids.tray,
    'an object': { id: t.A.ids.tray },
  };
  for (const [what, items] of Object.entries(cases)) {
    const r = await send(ACK, ackMsg(t.A.id, items), { db: t.db });
    assert.deepEqual([r.status, r.json], [400, { error: 'invalid' }], what);
  }
  const after = everything(t.db);
  for (const table of ['tray', 'support_nonces']) assert.deepEqual(after[table], before[table]);
  const extra = await send(ACK, { ...ackMsg(t.A.id, [t.A.ids.tray]), seq: 1 }, { db: t.db });
  assert.equal(extra.status, 400, 'an extra field on the tray routes too');
  const wrongKind = await send(TRAY, { ...fetchMsg(t.A.id), kind: 'tray-ack' }, { db: t.db });
  assert.equal(wrongKind.status, 400, 'a message for one tray route is refused on the other');
  const noTenant = await send(TRAY, fetchMsg(null), { db: t.db });
  assert.equal(noTenant.status, 400, 'only a publish can name no tenant');
});

test('a fetch hands over at most 200 items, oldest first, and says when there are more', async () => {
  const t = await openTwoTenants();
  for (let i = 0; i < TRAY_FETCH_LIMIT + 4; i += 1) {
    const minute = String(i % 60).padStart(2, '0');
    const hour = String(10 + Math.floor(i / 60)).padStart(2, '0');
    await t.A.q.insert('tray', { person_id: t.A.ids.staff, kind: 'reply', ticket_id: t.A.ids.tickets, body: `Reply ${i}`, submitted_at: `2026-12-03T${hour}:${minute}:00.000Z` });
  }
  const r = await send(TRAY, fetchMsg(t.A.id), { db: t.db });
  assert.equal(r.json.items.length, TRAY_FETCH_LIMIT);
  assert.equal(r.json.more, true);
  assert.equal(r.json.items[0].id, t.A.ids.tray, 'oldest first');
  for (let i = 0; i < r.json.items.length; i += TRAY_ACK_LIMIT) {
    assert.equal((await send(ACK, ackMsg(t.A.id, r.json.items.slice(i, i + TRAY_ACK_LIMIT).map((x) => x.id)), { db: t.db })).status, 200);
  }
  const rest = await send(TRAY, fetchMsg(t.A.id), { db: t.db });
  assert.equal(rest.json.items.length, 5);
  assert.equal(rest.json.more, false);
});

test('a replayed fetch gets nothing at all', async () => {
  const t = await openTwoTenants();
  const msg = fetchMsg(t.A.id);
  const first = await send(TRAY, msg, { db: t.db });
  assert.equal(first.json.items.length, 1);
  const again = await send(TRAY, msg, { db: t.db });
  assert.deepEqual([again.status, again.json], [409, { error: 'replayed' }]);
  assert.ok(!again.text.includes(t.A.ids.tray), 'no item in the refusal');
});

assertNoNetwork();
