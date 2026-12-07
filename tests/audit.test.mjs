// The audit writer: ids and codes only, anything else refused and nothing written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertNoNetwork } from './nonet.mjs';
import { twoTenants, migrated } from './seed.mjs';
import { auditRow, writeAudit, AuditRefused, AUDIT_ACTIONS, AUDIT_TARGETS } from '../lib/audit.mjs';
import { newId } from '../lib/ids.mjs';
import { TABLES } from '../lib/tables.mjs';

const AT = '2026-12-06T10:00:00.000Z';
const auditRows = (db) => db.sqlite.prepare('SELECT * FROM audit ORDER BY seq').all().map((r) => ({ ...r }));

test('a good entry is written with ids and codes, and the time defaults to now', async () => {
  const { db, A } = await twoTenants();
  await writeAudit(db, { at: AT, actor: 'support', action: 'publish', result: 'ok', tenant_id: A.id });
  await writeAudit(db, { actor: 'person', action: 'submit', tenant_id: A.id, person_id: A.ids.people, target: 'tray', target_id: A.ids.tray }, () => AT);
  await writeAudit(db, { actor: 'system', action: 'migrate' }, () => AT);
  assert.deepEqual(auditRows(db), [
    { seq: 1, at: AT, actor: 'support', action: 'publish', result: 'ok', tenant_id: A.id, person_id: null, target: null, target_id: null, reason: null },
    { seq: 2, at: AT, actor: 'person', action: 'submit', result: 'ok', tenant_id: A.id, person_id: A.ids.people, target: 'tray', target_id: A.ids.tray, reason: null },
    { seq: 3, at: AT, actor: 'system', action: 'migrate', result: 'ok', tenant_id: null, person_id: null, target: null, target_id: null, reason: null },
  ]);
  assert.match(auditRow({ actor: 'system', action: 'migrate' })[0], /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
});

test('anything that is not an id or a code is refused, and nothing is written', async () => {
  const db = await migrated();
  const name = 'Example Bakery Ltd';
  const email = 'owner@bakery.example';
  const bad = {
    'free text as the action': { actor: 'system', action: 'customer complained loudly' },
    'a name as the actor': { actor: name, action: 'create' },
    'a result off the list': { actor: 'system', action: 'create', result: 'ok, mostly' },
    'an email as the person': { actor: 'person', action: 'sign-in', person_id: email },
    'a name as the tenant': { actor: 'system', action: 'create', tenant_id: name },
    'a ticket id as the tenant': { actor: 'system', action: 'create', tenant_id: newId('tickets') },
    'a person id of the wrong kind': { actor: 'person', action: 'sign-in', person_id: newId('tenants') },
    'a sentence as the reason': { actor: 'system', action: 'create', result: 'refused', reason: 'they typed the wrong thing' },
    'a target off the list': { actor: 'system', action: 'create', target: 'audit' },
    'a target id of another kind': { actor: 'system', action: 'create', target: 'tickets', target_id: newId('quotes') },
    'a title as the target id': { actor: 'system', action: 'create', target: 'tickets', target_id: 'Contact form broken' },
    'an extra field': { actor: 'system', action: 'create', note: 'internal note' },
    'a message field': { actor: 'system', action: 'create', message: email },
    'a bad time': { at: '6 Dec 2026', actor: 'system', action: 'create' },
    'a time without milliseconds': { at: '2026-12-06T10:00:00Z', actor: 'system', action: 'create' },
    'no actor': { action: 'create' },
    'no action': { actor: 'system' },
    'a number as a code': { actor: 'system', action: 1 },
    'not an object': 'create',
    'an array': ['system', 'create'],
    'null': null,
  };
  for (const [what, entry] of Object.entries(bad)) {
    await assert.rejects(writeAudit(db, entry), AuditRefused, what);
  }
  assert.deepEqual(auditRows(db), []);
});

test('a refusal names the field, never the value', () => {
  try {
    auditRow({ actor: 'system', action: 'zq-canary-text' });
    assert.fail('should refuse');
  } catch (err) {
    assert.ok(err instanceof AuditRefused);
    assert.equal(err.field, 'action');
    assert.doesNotMatch(err.message, /zq-canary/);
  }
});

test('the lists are fixed codes, and every catalogue table can be a target', () => {
  for (const code of AUDIT_ACTIONS) assert.match(code, /^[a-z]+(-[a-z]+)*$/);
  assert.deepEqual([...AUDIT_TARGETS].sort(), ['tenants', ...Object.keys(TABLES)].sort());
  assert.ok(Object.isFrozen(AUDIT_ACTIONS) && Object.isFrozen(AUDIT_TARGETS));
});

test('through the helper, the tenant is always the helper\'s own', async () => {
  const { db, A } = await twoTenants();
  await A.q.audit({ actor: 'person', action: 'sign-in', person_id: A.ids.people });
  assert.equal(auditRows(db)[0].tenant_id, A.id);
  await assert.rejects(A.q.audit({ actor: 'person', action: 'sign-in', person_id: 'Jo' }), AuditRefused);
  assert.equal(auditRows(db).length, 1);
});

assertNoNetwork();
