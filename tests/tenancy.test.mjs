// The tenant-scoped query helper doing its normal job for one tenant: reads, writes, checks.
// (tests/tenancy-attack.test.mjs is the two-tenant attack suite.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertNoNetwork } from './nonet.mjs';
import { twoTenants, migrated, T0 } from './seed.mjs';
import { scoped, createTenant, QueryRefused, NotFound, LIST_LIMIT } from '../lib/tenancy.mjs';
import { newId, isIdFor, ID_PATTERN } from '../lib/ids.mjs';
import { TABLES } from '../lib/tables.mjs';

test('ids are random, 128 bits, with their table\'s prefix', () => {
  const seen = new Set();
  for (let i = 0; i < 500; i += 1) seen.add(newId('tickets'));
  assert.equal(seen.size, 500);
  for (const id of seen) {
    assert.match(id, ID_PATTERN);
    assert.ok(isIdFor('tickets', id));
    assert.ok(!isIdFor('quotes', id), 'a ticket id is never a quote id');
  }
  assert.ok(!isIdFor('nope', 'tk_' + '0'.repeat(32)));
  assert.ok(!isIdFor('__proto__', 'tk_' + '0'.repeat(32)));
  assert.throws(() => newId('switches'));
});

test('a tenant reads its own records', async () => {
  const { A } = await twoTenants();
  const t = await A.q.tenant();
  assert.equal(t.id, A.id);
  assert.equal(t.name, 'Example Bakery Ltd');
  assert.equal(t.allowance_used_minutes, 30);
  const ticket = await A.q.get('tickets', A.ids.tickets);
  assert.equal(ticket.ref, 'SUP-0001');
  assert.ok(!('tenant_id' in ticket), 'tenant_id is never handed back');
  assert.equal((await A.q.list('tickets')).length, 2);
  assert.equal(await A.q.count('tickets'), 2);
  assert.equal(await A.q.count('tickets', { status: 'quote-sent' }), 1);
  const events = await A.q.list('ticket_events', { where: { ticket_id: A.ids.tickets } });
  assert.deepEqual(events.map((e) => e.id), [A.ids.ticket_events]);
  assert.equal((await A.q.list('quotes', { where: { exclusions: null } })).length, 1, 'IS NULL filters');
});

test('list orders and limits', async () => {
  const { A } = await twoTenants();
  for (let i = 3; i <= 9; i += 1) {
    await A.q.insert('tickets', { ref: `SUP-000${i}`, title: `Ticket ${i}`, status: 'received', updated_at: `2026-12-0${i}T10:00:00.000Z` });
  }
  const newest = await A.q.list('tickets', { order: 'updated_at', desc: true, limit: 3 });
  assert.deepEqual(newest.map((t) => t.ref), ['SUP-0009', 'SUP-0008', 'SUP-0007']);
  assert.equal((await A.q.list('tickets', { order: 'ref' }))[0].ref, 'SUP-0001');
  for (const limit of [0, -1, LIST_LIMIT + 1, 1.5, '10', null]) {
    await assert.rejects(A.q.list('tickets', { limit }), QueryRefused, String(limit));
  }
});

test('insert, update and remove, and removing a ticket takes its timeline with it', async () => {
  const { A } = await twoTenants();
  const t = await A.q.insert('tickets', { ref: 'SUP-0100', title: 'Logo too small', status: 'received', updated_at: T0 });
  assert.ok(isIdFor('tickets', t.id));
  assert.equal(t.response_window, null);
  await A.q.insert('ticket_events', { ticket_id: t.id, at: T0, text: 'Thanks, we have it.' });
  assert.equal(await A.q.update('tickets', t.id, { status: 'resolved', updated_at: '2026-12-02T09:00:00.000Z' }), true);
  assert.equal((await A.q.get('tickets', t.id)).status, 'resolved');
  assert.equal(await A.q.remove('tickets', t.id), true);
  assert.equal(await A.q.get('tickets', t.id), null);
  assert.equal(await A.q.count('ticket_events', { ticket_id: t.id }), 0);
  assert.equal(await A.q.remove('tickets', t.id), false, 'twice: nothing to remove');
  assert.equal(await A.q.update('tickets', t.id, { title: 'x' }), false);
});

test('a caller-chosen id is kept when it fits the table', async () => {
  const { A } = await twoTenants();
  const id = newId('assets');
  const a = await A.q.insert('assets', { id, kind: 'domain', name: 'bakery.example' });
  assert.equal(a.id, id);
  await assert.rejects(A.q.insert('assets', { id, kind: 'domain', name: 'again' }), /already exists/);
  await assert.rejects(A.q.insert('assets', { id: newId('tickets'), kind: 'domain', name: 'x' }), QueryRefused, 'wrong kind of id');
  await assert.rejects(A.q.insert('assets', { id: 'as_1', kind: 'domain', name: 'x' }), QueryRefused);
});

test('values are checked against the catalogue, and refusals never repeat the value', async () => {
  const { A } = await twoTenants();
  const canary = 'zq-canary-value';
  const bad = {
    'unknown column': ['tickets', { ref: 'SUP-0200', title: 't', status: 'received', updated_at: T0, priority: 'P0' }],
    'secret-shaped column': ['people', { name: 'n', email: 'n@bakery.example', role: 'staff', created_at: T0, password: canary }],
    'enum': ['tickets', { ref: 'SUP-0200', title: 't', status: canary, updated_at: T0 }],
    'role': ['people', { name: 'n', email: 'n@bakery.example', role: 'admin', created_at: T0 }],
    'too long': ['tickets', { ref: 'SUP-0200', title: canary.repeat(50), status: 'received', updated_at: T0 }],
    'blank': ['tickets', { ref: 'SUP-0200', title: '   ', status: 'received', updated_at: T0 }],
    'missing': ['tickets', { ref: 'SUP-0200', status: 'received', updated_at: T0 }],
    'pattern': ['tickets', { ref: canary, title: 't', status: 'received', updated_at: T0 }],
    'time': ['tickets', { ref: 'SUP-0200', title: 't', status: 'received', updated_at: canary }],
    'email': ['people', { name: 'n', email: canary, role: 'staff', created_at: T0 }],
    'int': ['quotes', { version: 1.5, title: 't', scope: 's', price_pence: 1, valid_until: '2027-01-01', state: 'sent', hash: 'c'.repeat(64), sent_at: T0 }],
    'negative price': ['quotes', { version: 1, title: 't', scope: 's', price_pence: -1, valid_until: '2027-01-01', state: 'sent', hash: 'c'.repeat(64), sent_at: T0 }],
    'not an object': ['tickets', [canary]],
    'null': ['tickets', null],
  };
  for (const [what, [table, values]] of Object.entries(bad)) {
    await assert.rejects(A.q.insert(table, values), (err) => {
      assert.ok(err instanceof QueryRefused, what);
      assert.doesNotMatch(err.message, /zq-canary/, what);
      return true;
    });
  }
  await assert.rejects(A.q.update('tickets', A.ids.tickets, {}), QueryRefused, 'nothing to change');
  await assert.rejects(A.q.update('tickets', A.ids.tickets, { id: newId('tickets'), title: 'x' }), QueryRefused, 'ids never change');
  await assert.rejects(A.q.update('tickets', A.ids.tickets, { title: null }), QueryRefused, 'a required column can\'t be cleared');
  assert.equal(await A.q.update('tickets', A.ids.tickets, { response_window: null }), true, 'an optional one can');
});

test('the helper offers no raw SQL and can\'t be re-pointed', async () => {
  const { A, B } = await twoTenants();
  assert.ok(Object.isFrozen(A.q));
  assert.deepEqual(Object.keys(A.q).sort(), ['audit', 'count', 'get', 'insert', 'list', 'remove', 'tenant', 'tenantId', 'update']);
  assert.throws(() => { 'use strict'; A.q.tenantId = B.id; }, TypeError);
  assert.equal(A.q.tenantId, A.id);
  assert.equal((await A.q.tenant()).id, A.id);
});

test('createTenant makes the tenant and its id; nothing else about it can be chosen', async () => {
  const db = await migrated();
  const id = await createTenant(db, { name: 'Example Bakery Ltd' });
  assert.ok(isIdFor('tenants', id));
  assert.equal((await scoped(db, id).tenant()).name, 'Example Bakery Ltd');
  await assert.rejects(createTenant(db, { name: 'X', id: newId('tenants') }), QueryRefused);
  await assert.rejects(createTenant(db, { name: 'X', tenant_id: newId('tenants') }), QueryRefused);
  await assert.rejects(createTenant(db, { name: 'X', snapshot_seq: 5 }), QueryRefused);
  await assert.rejects(createTenant(db, { name: '' }), QueryRefused);
  await assert.rejects(createTenant(db, { name: 'X', plan_tier: 'gold' }), QueryRefused);
});

test('database errors come back as plain refusals, without the SQL', async () => {
  const { db, A } = await twoTenants();
  db.failWith(() => { throw new Error('D1_ERROR: no such table: tickets at offset 14 zq'); });
  await assert.rejects(A.q.get('tickets', A.ids.tickets), (err) => {
    assert.equal(err.message, 'The database could not do that.');
    return true;
  });
  db.failWith(null);
  await assert.rejects(A.q.insert('people', { name: 'Dup', email: 'owner@bakery.example', role: 'staff', created_at: T0 }), /already exists/);
});

test('every table in the catalogue works end to end', async () => {
  const { A } = await twoTenants();
  for (const table of Object.keys(TABLES)) {
    const rows = await A.q.list(table);
    assert.ok(rows.length >= 1, table);
    assert.deepEqual(await A.q.get(table, rows[0].id), rows[0], table);
  }
});

assertNoNetwork();
