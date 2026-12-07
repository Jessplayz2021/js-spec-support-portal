// Rows moving inside one customer's view from one publish to the next (B2a review): a timeline
// entry or quote moving off a ticket the snapshot drops, and emails and ticket references moving
// from row to row, or swapping. Each publish must end exactly as its snapshot says, whatever order
// the snapshot lists its rows in, with every row it keeps updated in place (the same row, never
// deleted and added again). And a database refusal inside the transaction never says not-found
// unless the customer really isn't there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertNoNetwork } from './nonet.mjs';
import { T0 } from './seed.mjs';
import {
  NOW_ISO, PUBLISH, TRAY, ACK, send, publishMsg, fetchMsg, ackMsg, freshNonce, openTwoTenants, snapshotFor,
  everything, auditRows, viewOf, expectedView,
} from './support-helpers.mjs';
import { publishSnapshot, fetchTray, ackTray, SupportRefused } from '../lib/tenancy.mjs';
import { newId } from '../lib/ids.mjs';

const VIEW_TABLES = ['people', 'assets', 'tickets', 'ticket_events', 'quotes'];
const rowidOf = (db, table, tenantId, id) => db.sqlite.prepare(`SELECT rowid AS r FROM ${table} WHERE tenant_id = ? AND id = ?`).get(tenantId, id)?.r;

/** Records every row deleted from the five view tables, cascades included (in a TEMP table, for
 *  this test only). -> a function giving "table/id" for each row deleted since the last call. */
function watchDeletes(db) {
  db.sqlite.exec('CREATE TEMP TABLE IF NOT EXISTS gone (tbl TEXT, id TEXT)');
  for (const table of VIEW_TABLES) {
    db.sqlite.exec(`CREATE TEMP TRIGGER IF NOT EXISTS gone_${table} AFTER DELETE ON main.${table} BEGIN INSERT INTO gone (tbl, id) VALUES ('${table}', OLD.id); END`);
  }
  db.sqlite.exec('DELETE FROM gone');
  return () => {
    const rows = db.sqlite.prepare('SELECT tbl, id FROM gone').all().map((r) => `${r.tbl}/${r.id}`);
    db.sqlite.exec('DELETE FROM gone');
    return rows;
  };
}

/** Publishes `first`, then each of `later` in turn. Each must succeed and leave exactly its
 *  snapshot, and every row it shares with the one before must still be the same row: never
 *  deleted (not even by a cascade) and added again. */
async function publishInTurn(t, first, ...later) {
  const { db, A } = t;
  const deleted = watchDeletes(db);
  const seq0 = (await A.q.tenant()).snapshot_seq;
  const r0 = await send(PUBLISH, publishMsg(A.id, seq0 + 1, first), { db });
  assert.equal(r0.status, 200, r0.text);
  let previous = first;
  for (const [i, snap] of later.entries()) {
    const kept = [];
    for (const table of VIEW_TABLES) {
      for (const row of snap[table]) {
        if (previous[table].some((p) => p.id === row.id)) kept.push([table, row.id, rowidOf(db, table, A.id, row.id)]);
      }
    }
    deleted();
    const r = await send(PUBLISH, publishMsg(A.id, seq0 + 2 + i, snap), { db });
    assert.equal(r.status, 200, `publish ${i + 2}: ${r.text}`);
    assert.deepEqual(viewOf(db, A.id), expectedView(snap), `publish ${i + 2}: exactly the snapshot`);
    const gone = new Set(deleted());
    for (const [table, id, rowid] of kept) {
      assert.ok(!gone.has(`${table}/${id}`), `publish ${i + 2}: ${table} ${id} was never deleted`);
      assert.equal(rowidOf(db, table, A.id, id), rowid, `publish ${i + 2}: ${table} ${id} kept in place`);
    }
    previous = snap;
  }
}

const edit = (snap, fn) => { const s = structuredClone(snap); fn(s); return s; };
const person = (email, name = 'Bakery New Staff') => ({ id: newId('people'), name, email, role: 'staff', created_at: T0 });
const ticket = (ref, title = 'Bakery opening hours') => ({ id: newId('tickets'), ref, title, status: 'received', updated_at: T0 });

// ----- Finding 1: a kept quote or timeline entry whose ticket the snapshot drops -----------------

test('a quote kept while the snapshot drops its ticket: left with no ticket', async () => {
  const t = await openTwoTenants();
  const first = snapshotFor('Bakery', 'bakery.example');
  const second = edit(first, (s) => { s.tickets.pop(); s.quotes[0].ticket_id = null; });
  await publishInTurn(t, first, second);
});

test('a quote kept while the snapshot drops its ticket: moved to a ticket it keeps', async () => {
  const t = await openTwoTenants();
  const first = snapshotFor('Bakery', 'bakery.example');
  const second = edit(first, (s) => { s.quotes[0].ticket_id = s.tickets[0].id; s.tickets.pop(); });
  await publishInTurn(t, first, second);
});

test('a timeline entry kept while the snapshot drops its ticket is moved in place, not deleted with it and added again', async () => {
  const t = await openTwoTenants();
  const first = snapshotFor('Bakery', 'bakery.example');
  const eventRow = () => rowidOf(t.db, 'ticket_events', t.A.id, first.ticket_events[0].id);
  const second = edit(first, (s) => { s.ticket_events[0].ticket_id = s.tickets[1].id; s.tickets.shift(); });
  const third = edit(second, (s) => { s.ticket_events[0].text = 'Bakery: moved, then edited'; });
  await publishInTurn(t, first);
  const before = eventRow();
  await publishInTurn(t, first, second, third);
  assert.equal(eventRow(), before, 'the same row throughout');
});

test('a quote and a timeline entry moved to a brand new ticket while their old ones go', async () => {
  const t = await openTwoTenants();
  const first = snapshotFor('Bakery', 'bakery.example');
  const fresh = ticket('SUP-0003');
  const second = edit(first, (s) => {
    s.tickets = [fresh];
    s.ticket_events[0].ticket_id = fresh.id;
    s.quotes[0].ticket_id = fresh.id;
  });
  // Listed first, and listed last: the order of the rows must not matter.
  const third = edit(second, (s) => { s.tickets.push(ticket('SUP-0004')); s.tickets.reverse(); });
  await publishInTurn(t, first, second, third, first);
});

test('a database refusal inside the transaction is never not-found while the customer is there', async () => {
  const t = await openTwoTenants();
  const { db, A } = t;
  const snap = snapshotFor('Bakery', 'bakery.example');
  assert.equal((await send(PUBLISH, publishMsg(A.id, 1, snap), { db })).status, 200);
  // A real foreign key failure after the nonce: a trigger (for this test only) adds a timeline
  // entry for a ticket that doesn't exist as the tenant row is updated.
  db.sqlite.exec(`CREATE TEMP TRIGGER bad_child AFTER UPDATE OF snapshot_seq ON main.tenants BEGIN
    INSERT INTO ticket_events (tenant_id, id, ticket_id, at, text) VALUES (NEW.id, 'ev_' || lower(hex(randomblob(16))), 'tk_' || lower(hex(randomblob(16))), '${T0}', 'x');
  END`);
  const before = everything(db);
  const r = await send(PUBLISH, publishMsg(A.id, 2, snap), { db });
  assert.deepEqual([r.status, r.json], [400, { error: 'invalid' }], 'a foreign key failure is invalid, not not-found');
  db.sqlite.exec('DROP TRIGGER bad_child');
  const after = everything(db);
  for (const table of ['tenants', 'people', 'tickets', 'ticket_events', 'quotes', 'support_nonces']) assert.deepEqual(after[table], before[table], table);
  assert.equal(auditRows(db).at(-1).reason, 'invalid');
  // The same at every step of a publish and on the tray routes (the database's own words).
  const steps = [/^UPDATE tenants/, /^DELETE FROM ticket_events/, /^UPDATE people/, /^INSERT INTO quotes/, /^DELETE FROM tickets/, /^SELECT id, person_id/, /^UPDATE tray/];
  for (const step of steps) {
    db.failWith((sql) => { if (step.test(sql)) throw new Error('D1_ERROR: FOREIGN KEY constraint failed: SQLITE_CONSTRAINT'); });
    const seq = (await A.q.tenant()).snapshot_seq + 1;
    const results = [
      await send(PUBLISH, publishMsg(A.id, seq, snap), { db }),
      await send(TRAY, fetchMsg(A.id), { db }),
      await send(ACK, ackMsg(A.id, [A.ids.tray]), { db }),
    ];
    db.failWith(null);
    for (const res of results) assert.notEqual(res.json?.error, 'not-found', `${step}: ${res.text}`);
    assert.ok(results.some((res) => res.status === 400 && res.json.error === 'invalid'), `${step}: refused as invalid`);
  }
});

test('a customer that is gone by the time the transaction runs is not-found, on every route', async () => {
  const t = await openTwoTenants();
  const { db } = t;
  const gone = newId('tenants');
  const before = everything(db);
  const meta = { nonce: freshNonce(), at: NOW_ISO };
  await assert.rejects(publishSnapshot(db, { tenantId: gone, seq: 2, ...meta, snapshot: snapshotFor('Bakery', 'bakery.example') }), (e) => e instanceof SupportRefused && e.reason === 'not-found' && e.status === 404);
  await assert.rejects(fetchTray(db, gone, { nonce: freshNonce(), at: NOW_ISO }), (e) => e instanceof SupportRefused && e.reason === 'not-found');
  await assert.rejects(ackTray(db, gone, [t.A.ids.tray], { nonce: freshNonce(), at: NOW_ISO }), (e) => e instanceof SupportRefused && e.reason === 'not-found');
  assert.deepEqual(everything(db), before, 'nothing written, not even the nonce');
});

// ----- Finding 3: unique emails and ticket references moving between rows ----------------------

test('an email moving from a kept person to a new one works whichever is listed first', async () => {
  for (const newFirst of [true, false]) {
    const t = await openTwoTenants();
    const first = snapshotFor('Bakery', 'bakery.example');
    const second = edit(first, (s) => {
      const taken = s.people[1].email;
      s.people[1].email = 'staff2@bakery.example';
      const p = person(taken);
      if (newFirst) s.people.unshift(p); else s.people.push(p);
    });
    await publishInTurn(t, first, second);
  }
});

test('an email moving from one kept person to another works in either order, and so does a swap', async () => {
  const t = await openTwoTenants();
  const first = snapshotFor('Bakery', 'bakery.example');
  const [owner, staff] = [first.people[0].email, first.people[1].email];
  const moved = edit(first, (s) => { s.people[0].email = staff; s.people[1].email = 'new-staff@bakery.example'; });
  const movedBack = edit(moved, (s) => { s.people[1].email = owner; s.people[0].email = 'temp@bakery.example'; s.people.reverse(); });
  const swapped = edit(movedBack, (s) => { [s.people[0].email, s.people[1].email] = [s.people[1].email, s.people[0].email]; });
  const swappedReversed = edit(swapped, (s) => { s.people.reverse(); [s.people[0].email, s.people[1].email] = [s.people[1].email, s.people[0].email]; });
  await publishInTurn(t, first, moved, movedBack, swapped, swappedReversed);
});

test('three emails going round in a circle, with a fourth person joining and one leaving', async () => {
  const t = await openTwoTenants();
  const first = edit(snapshotFor('Bakery', 'bakery.example'), (s) => { s.people.push(person('third@bakery.example', 'Bakery Third')); });
  const emails = first.people.map((p) => p.email);
  const rotated = edit(first, (s) => { s.people.forEach((p, i) => { p.email = emails[(i + 1) % 3]; }); });
  const changed = edit(rotated, (s) => { const gone = s.people.shift(); s.people.unshift(person(gone.email, 'Bakery Fourth')); s.people.reverse(); });
  await publishInTurn(t, first, rotated, changed);
});

test('ticket references move between tickets and swap, in any order, and a dropped ticket gives its reference up', async () => {
  const t = await openTwoTenants();
  const first = snapshotFor('Bakery', 'bakery.example');
  const swapped = edit(first, (s) => { [s.tickets[0].ref, s.tickets[1].ref] = [s.tickets[1].ref, s.tickets[0].ref]; });
  const swappedReversed = edit(swapped, (s) => { s.tickets.reverse(); [s.tickets[0].ref, s.tickets[1].ref] = [s.tickets[1].ref, s.tickets[0].ref]; });
  // SUP-0001's ticket is dropped and a new ticket takes its reference, listed first and then last.
  const takenFirst = edit(swappedReversed, (s) => {
    const dropped = s.tickets.findIndex((x) => x.ref === 'SUP-0001');
    const droppedId = s.tickets[dropped].id;
    s.tickets.splice(dropped, 1);
    s.ticket_events = s.ticket_events.filter((e) => e.ticket_id !== droppedId);
    s.quotes.forEach((q) => { if (q.ticket_id === droppedId) q.ticket_id = null; });
    s.tickets.unshift(ticket('SUP-0001'));
  });
  const keptToNew = edit(takenFirst, (s) => {
    const kept = s.tickets.find((x) => x.ref === 'SUP-0002');
    kept.ref = 'SUP-0003';
    s.tickets.push(ticket('SUP-0002'));
  });
  await publishInTurn(t, first, swapped, swappedReversed, takenFirst, keptToNew);
});

test('no parked value is ever left behind or shown, and the other customer is untouched', async () => {
  const t = await openTwoTenants();
  const otherBefore = viewOf(t.db, t.B.id);
  const first = snapshotFor('Bakery', 'bakery.example');
  const swapped = edit(first, (s) => {
    [s.people[0].email, s.people[1].email] = [s.people[1].email, s.people[0].email];
    [s.tickets[0].ref, s.tickets[1].ref] = [s.tickets[1].ref, s.tickets[0].ref];
  });
  await publishInTurn(t, first, swapped);
  const all = everything(t.db);
  assert.ok(all.people.every((p) => !/\s/.test(p.email)), 'no parked email');
  assert.ok(all.tickets.every((x) => /^SUP-\d{4,6}$/.test(x.ref)), 'no parked reference');
  assert.deepEqual(viewOf(t.db, t.B.id), otherBefore);
});

assertNoNetwork();
