// The two-tenant attack suite (threat T1 and T2 in docs/design.md). Two fictional customers,
// Example Bakery Ltd (A) and Demo Garage (B), each with people, assets, tickets, a timeline, a
// quote and a tray item. A attacks B through every operation of the query helper: it must never
// read, list, count, infer, change, remove or link to anything of B's. Then the same from B's
// side, and with no tenant at all.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertNoNetwork } from './nonet.mjs';
import { twoTenants, rowsOf, T0 } from './seed.mjs';
import { scoped, QueryRefused, NotFound, TenantRequired } from '../lib/tenancy.mjs';
import { newId } from '../lib/ids.mjs';
import { TABLES } from '../lib/tables.mjs';

const TABLE_LIST = Object.keys(TABLES);
const CHANGE = {
  people: { name: 'Changed by A' },
  assets: { name: 'Changed by A' },
  tickets: { title: 'Changed by A' },
  ticket_events: { text: 'Changed by A' },
  quotes: { title: 'Changed by A' },
  tray: { body: 'Changed by A' },
};
/** What an error looks like from outside: enough to tell two outcomes apart, if they differed. */
const outcome = async (promise) => {
  try {
    return { value: await promise };
  } catch (err) {
    return { error: { name: err.name, message: err.message, status: err.status } };
  }
};
/** A valid new row for each table in tenant `t` (its own parents), with extra fields. */
let serial = 0;
function newRow(t, table, extra = {}) {
  serial += 1;
  const base = {
    people: { name: 'New Person', email: `new-${serial}@people.example`, role: 'staff', created_at: T0 },
    assets: { kind: 'domain', name: 'new.example' },
    tickets: { ref: `SUP-${5000 + serial}`, title: 'New ticket', status: 'received', updated_at: T0 },
    ticket_events: { ticket_id: t.ids.tickets, at: T0, text: 'New event' },
    quotes: { version: 2, title: 'New quote', scope: 'Scope', price_pence: 100, valid_until: '2027-02-01', state: 'sent', hash: 'd'.repeat(64), sent_at: T0 },
    tray: { person_id: t.ids.people, kind: 'ticket', body: 'New request', submitted_at: T0 },
  }[table];
  return { ...base, ...extra };
}

for (const [attacker, victim] of [['A', 'B'], ['B', 'A']]) {
  test(`${attacker} lists and counts none of ${victim}'s rows, in every table`, async () => {
    const world = await twoTenants();
    const me = world[attacker];
    const them = world[victim];
    const theirs = rowsOf(world.db, them.id);
    const mine = rowsOf(world.db, me.id);
    for (const table of TABLE_LIST) {
      const listed = (await me.q.list(table)).map((r) => r.id).sort();
      assert.deepEqual(listed, mine[table].map((r) => r.id).sort(), `${table}: exactly my rows`);
      for (const r of theirs[table]) assert.ok(!listed.includes(r.id), `${table}: none of theirs`);
      assert.equal(await me.q.count(table), mine[table].length, `${table}: my count only`);
    }
    const t = await me.q.tenant();
    assert.equal(t.id, me.id, 'tenant() is my own tenant');
  });

  test(`${attacker} guessing ${victim}'s ids gets exactly what a made-up id gets`, async () => {
    const world = await twoTenants();
    const me = world[attacker];
    const them = world[victim];
    for (const table of TABLE_LIST) {
      const theirId = them.ids[table];
      const ghost = newId(table);
      assert.equal(await me.q.get(table, theirId), null, `${table}: get`);
      assert.deepEqual(await outcome(me.q.get(table, theirId)), await outcome(me.q.get(table, ghost)), `${table}: get looks the same`);
      assert.deepEqual(await me.q.list(table, { where: { id: theirId } }), [], `${table}: list by id`);
      assert.equal(await me.q.count(table, { id: theirId }), 0, `${table}: count by id`);
      assert.deepEqual(await outcome(me.q.update(table, theirId, CHANGE[table])), { value: false }, `${table}: update`);
      assert.deepEqual(await outcome(me.q.update(table, ghost, CHANGE[table])), { value: false }, `${table}: update a ghost`);
      assert.deepEqual(await outcome(me.q.remove(table, theirId)), { value: false }, `${table}: remove`);
      assert.deepEqual(await outcome(me.q.remove(table, ghost)), { value: false }, `${table}: remove a ghost`);
    }
    for (const [table, col] of [['ticket_events', 'ticket_id'], ['quotes', 'ticket_id'], ['tray', 'ticket_id'], ['tray', 'person_id']]) {
      const parent = col === 'person_id' ? them.ids.people : (table === 'quotes' ? them.ids.ticket2 : them.ids.tickets);
      assert.deepEqual(await me.q.list(table, { where: { [col]: parent } }), [], `${table} by their ${col}`);
      assert.equal(await me.q.count(table, { [col]: parent }), 0);
    }
  });

  test(`${attacker} can't change or remove anything of ${victim}'s: their rows stay byte for byte`, async () => {
    const world = await twoTenants();
    const me = world[attacker];
    const them = world[victim];
    const before = rowsOf(world.db, them.id);
    for (const table of TABLE_LIST) {
      await me.q.update(table, them.ids[table], CHANGE[table]);
      await me.q.remove(table, them.ids[table]);
    }
    await me.q.remove('tickets', them.ids.tickets); // would cascade to their timeline if it reached them
    assert.deepEqual(rowsOf(world.db, them.id), before);
  });

  test(`${attacker} can't link its own rows to ${victim}'s, and the refusal is the same as for a made-up id`, async () => {
    const world = await twoTenants();
    const me = world[attacker];
    const them = world[victim];
    const beforeMine = rowsOf(world.db, me.id);
    const beforeTheirs = rowsOf(world.db, them.id);
    const links = [
      ['ticket_events', { ticket_id: them.ids.tickets }, { ticket_id: newId('tickets') }],
      ['quotes', { ticket_id: them.ids.ticket2 }, { ticket_id: newId('tickets') }],
      ['tray', { person_id: them.ids.people }, { person_id: newId('people') }],
      ['tray', { ticket_id: them.ids.tickets }, { ticket_id: newId('tickets') }],
      ['tray', { quote_id: them.ids.quotes, kind: 'quote-decision', decision: 'accept' }, { quote_id: newId('quotes'), kind: 'quote-decision', decision: 'accept' }],
    ];
    for (const [table, theirLink, ghostLink] of links) {
      const viaTheirs = await outcome(me.q.insert(table, newRow(me, table, theirLink)));
      const viaGhost = await outcome(me.q.insert(table, newRow(me, table, ghostLink)));
      assert.deepEqual(viaTheirs, { error: { name: 'NotFound', message: 'Not found.', status: 404 } }, `${table} insert`);
      assert.deepEqual(viaTheirs, viaGhost, `${table}: same as a made-up id`);
      const [col] = Object.keys(theirLink);
      const mineId = me.ids[table];
      const upTheirs = await outcome(me.q.update(table, mineId, { [col]: theirLink[col] }));
      const upGhost = await outcome(me.q.update(table, mineId, { [col]: ghostLink[col] }));
      assert.deepEqual(upTheirs, upGhost, `${table} update: same as a made-up id`);
      assert.ok(upTheirs.error?.name === 'NotFound', `${table} update refused`);
    }
    assert.deepEqual(rowsOf(world.db, me.id), beforeMine, 'nothing written');
    assert.deepEqual(rowsOf(world.db, them.id), beforeTheirs, 'theirs untouched');
  });

  test(`${attacker} reusing ${victim}'s ids, references and emails makes separate rows and reveals nothing`, async () => {
    const world = await twoTenants();
    const me = world[attacker];
    const them = world[victim];
    const beforeTheirs = rowsOf(world.db, them.id);
    for (const table of TABLE_LIST) {
      const row = await me.q.insert(table, newRow(me, table, { id: them.ids[table] }));
      assert.equal(row.id, them.ids[table], `${table}: the id is mine now, in my tenant`);
      assert.deepEqual(await me.q.get(table, them.ids[table]), row);
    }
    const theirOwner = beforeTheirs.people.find((p) => p.role === 'owner');
    const sameEmail = await outcome(me.q.insert('people', { name: 'Same Email', email: theirOwner.email, role: 'owner', created_at: T0 }));
    assert.ok(sameEmail.value, 'an email another tenant uses is not refused (so it reveals nothing)');
    const sameRef = await outcome(me.q.insert('tickets', { ref: 'SUP-0001', title: 'x', status: 'received', updated_at: T0 }));
    assert.deepEqual(sameRef.error?.message, 'Refused: already exists.', 'SUP-0001 clashes with my own SUP-0001 only');
    assert.deepEqual(rowsOf(world.db, them.id), beforeTheirs, 'theirs untouched');
    for (const table of TABLE_LIST) {
      assert.deepEqual(await them.q.get(table, them.ids[table]), Object.fromEntries(Object.entries(beforeTheirs[table].find((r) => r.id === them.ids[table])).filter(([k]) => k !== 'tenant_id')), `${table}: theirs still reads the same`);
    }
  });
}

test('tenant_id can never be passed in: not in values, changes, filters, order or the audit', async () => {
  const { A, B } = await twoTenants();
  await assert.rejects(A.q.insert('tickets', { ref: 'SUP-0300', title: 't', status: 'received', updated_at: T0, tenant_id: B.id }), QueryRefused);
  await assert.rejects(A.q.update('tickets', A.ids.tickets, { tenant_id: B.id }), QueryRefused);
  await assert.rejects(A.q.update('tickets', A.ids.tickets, { title: 'x', tenant_id: B.id }), QueryRefused);
  await assert.rejects(A.q.list('tickets', { where: { tenant_id: B.id } }), QueryRefused);
  await assert.rejects(A.q.count('tickets', { tenant_id: B.id }), QueryRefused);
  await assert.rejects(A.q.list('tickets', { order: 'tenant_id' }), QueryRefused);
  await assert.rejects(A.q.audit({ actor: 'system', action: 'create', tenant_id: B.id }), QueryRefused);
  assert.equal(await B.q.count('tickets'), 2);
});

test('table and column names can\'t be injected; values are always bound', async () => {
  const { db, A, B } = await twoTenants();
  const tables = ['tickets; DROP TABLE tenants', 'tickets WHERE 1=1 --', 'tenants', 'audit', 'switches', 'schema_migrations', 'sqlite_master', '__proto__', 'constructor', 'toString', 'hasOwnProperty', '', 'TICKETS', null, undefined, 1, ['tickets'], { toString: () => 'tickets' }];
  for (const table of tables) {
    for (const call of [() => A.q.get(table, A.ids.tickets), () => A.q.list(table), () => A.q.count(table), () => A.q.insert(table, {}), () => A.q.update(table, A.ids.tickets, { title: 'x' }), () => A.q.remove(table, A.ids.tickets)]) {
      await assert.rejects(call(), QueryRefused, String(table));
    }
  }
  const columns = ['id = id OR 1=1 --', '1', '__proto__', 'constructor', 'title; DROP TABLE tickets', 'title OR 1', '(SELECT 1)', 'TITLE'];
  for (const col of columns) {
    await assert.rejects(A.q.list('tickets', { where: { [col]: 'x' } }), QueryRefused, col);
    await assert.rejects(A.q.list('tickets', { order: col }), QueryRefused, col);
  }
  const whereProto = JSON.parse('{"__proto__": {"x": 1}}');
  await assert.rejects(A.q.list('tickets', { where: whereProto }), QueryRefused, 'an own __proto__ key');
  for (const value of [{}, [], true, 1.5, () => 1]) {
    await assert.rejects(A.q.list('tickets', { where: { title: value } }), QueryRefused, typeof value);
  }
  const sneaky = ["' OR '1'='1", `${B.ids.tickets}' OR tenant_id != '`, `x' UNION SELECT id, name FROM tenants --`, '%', '*'];
  for (const value of sneaky) {
    assert.deepEqual(await A.q.list('tickets', { where: { title: value } }), [], value);
    assert.deepEqual(await A.q.list('tickets', { where: { id: value } }), [], value);
    assert.equal(await A.q.get('tickets', value), null, value);
  }
  assert.equal(await A.q.list('tickets', { desc: "DESC; DROP TABLE tickets" }).then((r) => r.length), 2, 'desc is only ever true or false');
  assert.ok(db.sqlite.prepare('SELECT COUNT(*) AS n FROM tenants').get().n === 2, 'nothing dropped');
});

test('no tenant, or anything that is not exactly a tenant id: refused before any query', async () => {
  const { db, A, B } = await twoTenants();
  const hex = A.id.slice(3);
  const cases = [
    undefined, null, '', ' ', 'tn_', `tn_${hex.slice(1)}`, `tn_${hex}0`, `TN_${hex}`, `tn_${hex.toUpperCase()}`, ` ${A.id}`, `${A.id} `, `${A.id}\n`,
    `pe_${hex}`, `tk_${hex}`, '%', '*', "' OR '1'='1", `${A.id}' OR '1'='1`, 0, 1, NaN, true, {}, [], [A.id], { toString: () => A.id }, new String(A.id), Symbol('t'),
  ];
  const prepared = db.prepared;
  for (const tenantId of cases) assert.throws(() => scoped(db, tenantId), TenantRequired, String(typeof tenantId === 'symbol' ? 'symbol' : tenantId));
  assert.equal(db.prepared, prepared, 'not one statement was prepared');
  assert.throws(() => scoped(null, A.id), /No database/);
  assert.throws(() => scoped({}, A.id), /No database/);
  assert.equal((await scoped(db, B.id).tenant()).id, B.id, 'a real tenant id works');
});

test('a well-formed tenant id that does not exist sees nothing and can create nothing', async () => {
  const { db, A } = await twoTenants();
  const nobody = scoped(db, newId('tenants'));
  assert.equal(await nobody.tenant(), null);
  for (const table of TABLE_LIST) {
    assert.deepEqual(await nobody.list(table), []);
    assert.equal(await nobody.get(table, A.ids[table]), null);
  }
  await assert.rejects(nobody.insert('assets', { kind: 'domain', name: 'x.example' }), NotFound);
});

test('every statement the helper sends is bound to its own tenant as ?1', async () => {
  const { db, A, B } = await twoTenants();
  db.log.length = 0;
  const swallow = (p) => p.then(() => {}, () => {});
  for (const table of TABLE_LIST) {
    await swallow(A.q.get(table, B.ids[table]));
    await swallow(A.q.list(table, { where: { id: B.ids[table] }, order: 'id', desc: true, limit: 5 }));
    await swallow(A.q.count(table, { id: B.ids[table] }));
    await swallow(A.q.update(table, B.ids[table], CHANGE[table]));
    await swallow(A.q.remove(table, B.ids[table]));
    await swallow(A.q.insert(table, newRow(A, table)));
    await swallow(A.q.insert(table, newRow(A, table, { id: B.ids[table] })));
  }
  await swallow(A.q.insert('ticket_events', newRow(A, 'ticket_events', { ticket_id: B.ids.tickets })));
  await swallow(A.q.tenant());
  await swallow(A.q.audit({ actor: 'system', action: 'create' }));
  assert.ok(db.log.length > 50, `${db.log.length} statements`);
  for (const { sql, params } of db.log) {
    if (/^INSERT INTO audit /.test(sql)) {
      assert.equal(params[4], A.id, 'the audit row carries A');
      continue;
    }
    assert.equal(params[0], A.id, sql);
    assert.match(sql, /\bWHERE tenant_id = \?1( |$)|^INSERT INTO [a-z_]+ \(tenant_id, |^SELECT .* FROM tenants WHERE id = \?1$/, sql);
    assert.doesNotMatch(sql, new RegExp(B.id), 'B\'s tenant id never appears');
  }
});

test('the audit cannot be read through the helper, and A\'s entries carry A only', async () => {
  const { db, A, B } = await twoTenants();
  await A.q.audit({ actor: 'person', action: 'submit', person_id: A.ids.people, target: 'tray', target_id: A.ids.tray });
  await B.q.audit({ actor: 'person', action: 'submit', person_id: B.ids.people, target: 'tray', target_id: B.ids.tray });
  await assert.rejects(A.q.list('audit'), QueryRefused);
  await assert.rejects(A.q.get('audit', 1), QueryRefused);
  const rows = db.sqlite.prepare('SELECT tenant_id, person_id FROM audit ORDER BY seq').all().map((r) => ({ ...r }));
  assert.deepEqual(rows, [{ tenant_id: A.id, person_id: A.ids.people }, { tenant_id: B.id, person_id: B.ids.people }]);
});

assertNoNetwork();
