// SUPPORT's publish under attack (B2a): one tenant's publish against the other's data (both ways
// round), a failure half-way through (all or nothing), and races (two publishes with the same
// sequence, or the same nonce, at once: exactly one wins).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertNoNetwork } from './nonet.mjs';
import { LIVE_HOST } from './helpers.mjs';
import { rowsOf } from './seed.mjs';
import {
  PUBLISH, TRAY, send, sign, encode, publishMsg, createMsg, fetchMsg, freshNonce, openTwoTenants, snapshotFor,
  everything, viewOf, expectedView,
} from './support-helpers.mjs';
import { newId } from '../lib/ids.mjs';

const pairs = (t) => [['Bakery', 'bakery.example', t.A, t.B], ['Garage', 'garage.example', t.B, t.A]];

test('a publish for one tenant never touches the other, even reusing every one of its ids', async () => {
  const t = await openTwoTenants();
  const emails = { [t.A.id]: 'owner@bakery.example', [t.B.id]: 'owner@garage.example' };
  for (const [tag, domain, me, other] of pairs(t)) {
    const otherBefore = rowsOf(t.db, other.id);
    // The other tenant's own ids, references and emails, published as mine.
    const snap = snapshotFor(tag, domain, { people: other.ids.people, staff: other.ids.staff, assets: other.ids.assets, tickets: other.ids.tickets, ticket2: other.ids.ticket2, ticket_events: other.ids.ticket_events, quotes: other.ids.quotes });
    snap.people[0].email = emails[other.id];
    const seq = (await me.q.tenant()).snapshot_seq + 1;
    const r = await send(PUBLISH, publishMsg(me.id, seq, snap), { db: t.db });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(rowsOf(t.db, other.id), otherBefore, `${tag}: the other tenant byte for byte the same`);
    assert.deepEqual(viewOf(t.db, me.id), expectedView(snap), `${tag}: the same ids are separate rows of mine`);
    // And an empty snapshot for me removes my rows only.
    const empty = { ...snap, people: [], assets: [], tickets: [], ticket_events: [], quotes: [] };
    assert.equal((await send(PUBLISH, publishMsg(me.id, seq + 1, empty), { db: t.db })).status, 200);
    assert.deepEqual(rowsOf(t.db, other.id), otherBefore, `${tag}: emptying mine leaves theirs`);
  }
});

test('a publish cannot point at the other tenant\'s ticket, and changes nothing trying', async () => {
  const t = await openTwoTenants();
  for (const [tag, domain, me, other] of pairs(t)) {
    const before = everything(t.db);
    const snap = snapshotFor(tag, domain);
    snap.ticket_events[0].ticket_id = other.ids.tickets;
    const r = await send(PUBLISH, publishMsg(me.id, 1, snap), { db: t.db });
    assert.deepEqual([r.status, r.json], [400, { error: 'invalid' }], tag);
    const after = everything(t.db);
    for (const table of ['tenants', 'people', 'tickets', 'ticket_events', 'quotes', 'support_nonces']) assert.deepEqual(after[table], before[table], `${tag}: ${table}`);
  }
});

test('a message signed for one tenant cannot be turned on the other, nor sent to the live address', async () => {
  const t = await openTwoTenants();
  const before = everything(t.db);
  const bytes = encode(publishMsg(t.A.id, 1, snapshotFor('Bakery', 'bakery.example')));
  const signature = await sign(bytes);
  const swapped = new TextEncoder().encode(new TextDecoder().decode(bytes).replace(t.A.id, t.B.id));
  const r = await send(PUBLISH, null, { db: t.db, body: swapped, signature });
  assert.deepEqual([r.status, r.json], [401, { error: 'bad-signature' }], 'the tenant is inside what is signed');
  const live = await send(PUBLISH, null, { db: t.db, body: bytes, signature, host: LIVE_HOST });
  assert.deepEqual([live.status, live.json], [400, { error: 'invalid' }], 'a demo message is refused at the live address');
  const after = everything(t.db);
  for (const table of ['tenants', 'people', 'tickets', 'support_nonces']) assert.deepEqual(after[table], before[table]);
});

test('a failure half-way through leaves nothing behind: not the rows, the sequence, the nonce or the audit', async () => {
  const t = await openTwoTenants();
  const steps = [/^INSERT INTO support_nonces/, /^UPDATE tenants/, /^DELETE FROM tickets/, /^INSERT INTO people/, /^INSERT INTO tickets/, /^INSERT INTO quotes/, /^INSERT INTO audit/, /^DELETE FROM support_nonces/];
  for (const step of steps) {
    const before = everything(t.db);
    const msg = publishMsg(t.A.id, 1, snapshotFor('Bakery', 'bakery.example'));
    t.db.failWith((sql) => { if (step.test(sql)) throw new Error('D1_ERROR: simulated failure'); });
    const r = await send(PUBLISH, msg, { db: t.db });
    t.db.failWith(null);
    assert.deepEqual([r.status, r.json], [500, { error: 'failed' }], String(step));
    assert.deepEqual(everything(t.db), before, `${step}: nothing at all changed`);
  }
  // The same message (same nonce) then goes through: the failed attempt used nothing up.
  const msg = publishMsg(t.A.id, 1, snapshotFor('Bakery', 'bakery.example'));
  t.db.failWith((sql) => { if (/^INSERT INTO quotes/.test(sql)) throw new Error('D1_ERROR: simulated failure'); });
  assert.equal((await send(PUBLISH, msg, { db: t.db })).status, 500);
  t.db.failWith(null);
  assert.equal((await send(PUBLISH, msg, { db: t.db })).status, 200);
  assert.deepEqual(viewOf(t.db, t.A.id), expectedView(msg.snapshot));
});

test('a failure half-way through making a new tenant leaves no tenant', async () => {
  const t = await openTwoTenants();
  const before = everything(t.db);
  t.db.failWith((sql) => { if (/^INSERT INTO ticket_events/.test(sql)) throw new Error('D1_ERROR: simulated failure'); });
  const msg = createMsg(null, snapshotFor('Garage', 'garage.example'));
  const r = await send(PUBLISH, msg, { db: t.db });
  t.db.failWith(null);
  assert.equal(r.status, 500);
  assert.deepEqual(everything(t.db), before);
  // So SUPPORT can simply send it again: the id was never taken.
  assert.deepEqual((await send(PUBLISH, msg, { db: t.db })).json, { ok: true, tenant: msg.tenant, seq: 1 });
});

/** Holds each transaction until `expected` of them have reached the database (or half a second
 *  has passed), then lets them run: so every racer has passed every check before any commits, and
 *  it is the database that decides. -> { n }, the number that arrived. */
function raceAtTheDatabase(db, expected) {
  const original = db.batch.bind(db);
  const seen = { n: 0 };
  const waiting = [];
  db.batch = async (statements) => {
    seen.n += 1;
    if (seen.n >= expected) waiting.splice(0).forEach((go) => go());
    else await new Promise((go) => { waiting.push(go); setTimeout(go, 500); });
    return original(statements);
  };
  return seen;
}

test('two publishes with the same sequence at once: exactly one wins, whole', async () => {
  const t = await openTwoTenants();
  for (const seq of [1, 2, 3]) {
    const batches = raceAtTheDatabase(t.db, 2);
    const one = snapshotFor('Bakery', 'bakery.example');
    const two = snapshotFor('Bakery', 'bakery.example');
    two.tickets[0].title = 'The other publish';
    const results = await Promise.all([one, two].map((snap) => send(PUBLISH, publishMsg(t.A.id, seq, snap), { db: t.db })));
    const statuses = results.map((r) => r.status).sort();
    assert.deepEqual(statuses, [200, 409], `seq ${seq}: one wins, one is refused`);
    assert.equal(batches.n, 2, 'both got as far as the database: it was the database that decided');
    const loser = results.find((r) => r.status === 409);
    assert.deepEqual(loser.json, { error: 'old-sequence' });
    const winner = results.findIndex((r) => r.status === 200);
    assert.deepEqual(viewOf(t.db, t.A.id), expectedView([one, two][winner]), 'the winner\'s snapshot, whole, and none of the loser\'s');
    assert.equal((await t.A.q.tenant()).snapshot_seq, seq);
  }
});

test('five publishes racing with the same sequence: exactly one wins', async () => {
  const t = await openTwoTenants();
  const results = await Promise.all(Array.from({ length: 5 }, () => send(PUBLISH, publishMsg(t.A.id, 1, snapshotFor('Bakery', 'bakery.example')), { db: t.db })));
  assert.equal(results.filter((r) => r.status === 200).length, 1);
  assert.equal(results.filter((r) => r.status === 409).length, 4);
});

test('two requests with the same nonce at once: exactly one wins', async () => {
  const t = await openTwoTenants();
  const nonce = freshNonce();
  const batches = raceAtTheDatabase(t.db, 3);
  const results = await Promise.all([
    send(PUBLISH, publishMsg(t.A.id, 1, snapshotFor('Bakery', 'bakery.example'), { nonce }), { db: t.db }),
    send(PUBLISH, publishMsg(t.B.id, 1, snapshotFor('Garage', 'garage.example'), { nonce }), { db: t.db }),
    send(TRAY, fetchMsg(t.A.id, { nonce }), { db: t.db }),
  ]);
  assert.equal(batches.n, 3);
  assert.equal(results.filter((r) => r.status === 200).length, 1, results.map((r) => r.text).join(' '));
  assert.ok(results.filter((r) => r.status !== 200).every((r) => r.status === 409 && r.json.error === 'replayed'));
  assert.equal(t.db.sqlite.prepare('SELECT COUNT(*) AS n FROM support_nonces').get().n, 1);
});

test('racing to make a new tenant with one nonce makes exactly one', async () => {
  const t = await openTwoTenants();
  const tenantsBefore = t.db.sqlite.prepare('SELECT COUNT(*) AS n FROM tenants').get().n;
  const msg = createMsg(null, snapshotFor('Garage', 'garage.example'), { nonce: freshNonce() });
  const results = await Promise.all([send(PUBLISH, msg, { db: t.db }), send(PUBLISH, msg, { db: t.db })]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  assert.equal(t.db.sqlite.prepare('SELECT COUNT(*) AS n FROM tenants').get().n, tenantsBefore + 1);
  assert.equal(results.find((r) => r.status === 200).json.tenant, msg.tenant);
});

test('racing to make the same tenant with two nonces makes it once, and the loser is told it exists', async () => {
  const t = await openTwoTenants();
  const tenantsBefore = t.db.sqlite.prepare('SELECT COUNT(*) AS n FROM tenants').get().n;
  const id = newId('tenants');
  const one = snapshotFor('Garage', 'garage.example');
  const two = snapshotFor('Garage', 'garage.example');
  two.tenant.name = 'Demo Garage (the other attempt)';
  const batches = raceAtTheDatabase(t.db, 2);
  const results = await Promise.all([one, two].map((snap) => send(PUBLISH, createMsg(id, snap), { db: t.db })));
  assert.equal(batches.n, 2, 'both got past the read: it was the database that decided');
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  assert.deepEqual(results.find((r) => r.status === 409).json, { error: 'exists' });
  assert.equal(t.db.sqlite.prepare('SELECT COUNT(*) AS n FROM tenants').get().n, tenantsBefore + 1);
  const winner = results.findIndex((r) => r.status === 200);
  assert.deepEqual(viewOf(t.db, id), expectedView([one, two][winner]), 'the winner\'s snapshot, whole');
  assert.equal(t.db.sqlite.prepare('SELECT name FROM tenants WHERE id = ?').get(id).name, [one, two][winner].tenant.name);
});

assertNoNetwork();
