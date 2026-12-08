// Migrations and the schema: forward-only, all or nothing, the same text as migrations/*.sql,
// the kill switch starting closed, and tenancy built into the keys.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { assertNoNetwork } from './nonet.mjs';
import { call } from './helpers.mjs';
import { FakeD1 } from './fake-d1.mjs';
import { migrated, twoTenants, T0 } from './seed.mjs';
import { MIGRATIONS, MigrationRefused, migrate, splitSql, recordLine } from '../lib/migrations.mjs';
import { TABLES, TENANT_COLUMNS } from '../lib/tables.mjs';
import { PREFIXES } from '../lib/ids.mjs';

const tableNames = (db) => db.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
const columnsOf = (db, t) => db.sqlite.prepare(`PRAGMA table_info(${t})`).all().map((r) => ({ ...r }));

test('each migration matches its file in migrations/, numbered 1, 2, 3 with no gaps', () => {
  const files = fs.readdirSync(new URL('../migrations/', import.meta.url)).sort();
  assert.deepEqual(files, MIGRATIONS.map((m) => `${m.name}.sql`));
  MIGRATIONS.forEach((m, i) => {
    assert.equal(m.version, i + 1);
    assert.match(m.name, new RegExp(`^${String(m.version).padStart(4, '0')}_[a-z0-9_]+$`));
    const text = fs.readFileSync(new URL(`../migrations/${m.name}.sql`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    assert.equal(m.sql, text, `${m.name}: lib/migrations.mjs and the .sql file differ`);
  });
});

const ALL_TABLES = ['assets', 'audit', 'people', 'quotes', 'schema_migrations', 'support_nonces', 'support_refusals', 'switches', 'tenants', 'ticket_events', 'tickets', 'tray'];
const LATEST = MIGRATIONS.length;
const ALL_VERSIONS = MIGRATIONS.map((m) => m.version);
const schemaOf = (db) => db.sqlite.prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all().map((r) => ({ ...r }));
const recorded = (db) => db.sqlite.prepare('SELECT version, name, applied_at FROM schema_migrations ORDER BY version').all().map((r) => ({ ...r }));

test('a fresh database gets every table, and migrating again changes nothing', async () => {
  const db = new FakeD1();
  assert.deepEqual(await migrate(db), { from: 0, to: LATEST, applied: ALL_VERSIONS });
  assert.deepEqual(tableNames(db), ALL_TABLES);
  assert.deepEqual(await migrate(db), { from: LATEST, to: LATEST, applied: [] });
  const rows = recorded(db);
  assert.deepEqual(rows.map(({ version, name }) => ({ version, name })), [{ version: 1, name: '0001_init' }, { version: 2, name: '0002_publish' }]);
  for (const row of rows) assert.match(row.applied_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
});

test('every migration ends by recording itself, so pasting it by hand equals migrate()', async () => {
  for (const m of MIGRATIONS) assert.equal(splitSql(m.sql).at(-1), recordLine(m), m.name);
  const byHand = new FakeD1();
  // As pasted into the console, one file after another (line endings as git checked them out
  // don't matter).
  for (const m of MIGRATIONS) byHand.sqlite.exec(fs.readFileSync(new URL(`../migrations/${m.name}.sql`, import.meta.url), 'utf8').replace(/\r\n/g, '\n'));
  const byApp = await migrated();
  assert.deepEqual(schemaOf(byHand), schemaOf(byApp));
  assert.deepEqual(recorded(byHand).map((r) => r.version), ALL_VERSIONS);
  assert.deepEqual(await migrate(byHand), { from: LATEST, to: LATEST, applied: [] }, 'nothing left to do after a hand paste');
});

test('a database newer than the code is refused, never touched', async () => {
  const db = await migrated();
  db.sqlite.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (99, ?, ?)').run('0099_future', T0);
  const before = db.log.length;
  await assert.rejects(migrate(db), (err) => err instanceof MigrationRefused && err.reason === 'database-newer-than-code');
  const ran = db.log.slice(before).map((s) => s.sql);
  assert.equal(ran.length, 2, 'only the tracking table check and the version read');
  assert.match(ran[0], /^CREATE TABLE IF NOT EXISTS schema_migrations/);
  assert.match(ran[1], /^SELECT MAX\(version\)/);
});

test('a migration that fails half-way leaves nothing behind (one transaction)', async () => {
  const db = new FakeD1();
  db.failWith((sql) => { if (/CREATE TABLE tray/.test(sql)) throw new Error('D1_ERROR: simulated failure'); });
  await assert.rejects(migrate(db), /simulated/);
  assert.deepEqual(tableNames(db), ['schema_migrations'], 'no half-made schema');
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get().n, 0);
  db.failWith(null);
  assert.deepEqual((await migrate(db)).applied, ALL_VERSIONS, 'and it can simply run again');
});

test('splitSql keeps a trigger whole and drops comments', () => {
  const parts = splitSql(MIGRATIONS[0].sql);
  assert.ok(parts.every((s) => !s.includes('--')));
  const trigger = parts.filter((s) => /CREATE TRIGGER/.test(s));
  assert.equal(trigger.length, 1);
  assert.match(trigger[0], /BEGIN\n\s+SELECT RAISE\(ABORT, 'audit is append-only'\);\nEND$/);
  assert.throws(() => splitSql('CREATE TABLE x (a)'), MigrationRefused);
});

test('the kill switch starts closed: the portal opens only when Jess sets it to 0', async () => {
  const db = await migrated();
  assert.deepEqual({ ...db.sqlite.prepare('SELECT * FROM switches').get() }, { id: 1, portal_off: 1 });
  assert.equal((await call('/', { db })).status, 503);
  db.sqlite.exec('UPDATE switches SET portal_off = 0;');
  assert.equal((await call('/', { db })).status, 200);
  db.sqlite.exec('UPDATE switches SET portal_off = 1;');
  assert.equal((await call('/', { db })).status, 503);
  assert.throws(() => db.sqlite.exec('UPDATE switches SET portal_off = 2'), /CHECK/);
  assert.throws(() => db.sqlite.exec('INSERT INTO switches (id, portal_off) VALUES (2, 0)'), /CHECK/);
});

test('the catalogue and the schema list exactly the same columns', async () => {
  const db = await migrated();
  for (const [table, columns] of Object.entries(TABLES)) {
    const names = columnsOf(db, table).map((c) => c.name);
    assert.deepEqual(names.sort(), ['id', 'tenant_id', ...Object.keys(columns)].sort(), table);
  }
  const tenantCols = columnsOf(db, 'tenants').map((c) => c.name).sort();
  assert.deepEqual(tenantCols, ['id', 'created_at', 'published_at', 'snapshot_seq', ...Object.keys(TENANT_COLUMNS)].sort());
  assert.deepEqual(Object.keys(PREFIXES).sort(), ['tenants', ...Object.keys(TABLES)].sort());
});

test('every tenant table is keyed (tenant_id, id), tenant_id first', async () => {
  const db = await migrated();
  for (const table of Object.keys(TABLES)) {
    const pk = columnsOf(db, table).filter((c) => c.pk > 0).sort((x, y) => x.pk - y.pk).map((c) => c.name);
    assert.deepEqual(pk, ['tenant_id', 'id'], table);
    assert.equal(columnsOf(db, table).find((c) => c.name === 'tenant_id').notnull, 1, `${table}.tenant_id NOT NULL`);
  }
});

test('no column could hold a secret, a password or payment details', async () => {
  const db = await migrated();
  const secretish = /pass|secret|token|card|iban|sort_?code|cvv|cvc|\bpin\b|api_?key|private|salt|account_number/i;
  for (const table of tableNames(db)) {
    for (const { name } of columnsOf(db, table)) assert.doesNotMatch(name, secretish, `${table}.${name}`);
  }
});

test('even raw SQL cannot tie one tenant\'s timeline or quote to another tenant\'s ticket', async () => {
  const { db, A, B } = await twoTenants();
  const evId = 'ev_' + '1'.repeat(32);
  assert.throws(() => db.sqlite.prepare('INSERT INTO ticket_events (tenant_id, id, ticket_id, at, text) VALUES (?, ?, ?, ?, ?)').run(A.id, evId, B.ids.tickets, T0, 'x'), /FOREIGN KEY/);
  assert.throws(() => db.sqlite.prepare('UPDATE ticket_events SET ticket_id = ? WHERE tenant_id = ?').run(B.ids.tickets, A.id), /FOREIGN KEY/);
  assert.throws(() => db.sqlite.prepare('UPDATE quotes SET ticket_id = ? WHERE tenant_id = ?').run(B.ids.tickets, A.id), /FOREIGN KEY/);
  assert.throws(() => db.sqlite.prepare('INSERT INTO people (tenant_id, id, name, email, role, created_at) VALUES (?, ?, ?, ?, ?, ?)').run('tn_' + '0'.repeat(32), 'pe_' + '0'.repeat(32), 'X', 'x@x.example', 'staff', T0), /FOREIGN KEY/, 'no tenant, no row');
});

test('the audit is append-only, and removing a tenant takes all of its rows but keeps the audit', async () => {
  const { db, A, B } = await twoTenants();
  await A.q.audit({ actor: 'system', action: 'create', target: 'tickets', target_id: A.ids.tickets });
  assert.throws(() => db.sqlite.exec("UPDATE audit SET action = 'remove'"), /append-only/);
  db.sqlite.prepare('DELETE FROM tenants WHERE id = ?').run(A.id);
  for (const t of Object.keys(TABLES)) {
    assert.equal(db.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE tenant_id = ?`).get(A.id).n, 0, `${t}: A's rows gone`);
    assert.ok(db.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE tenant_id = ?`).get(B.id).n > 0, `${t}: B's rows kept`);
  }
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM audit WHERE tenant_id = ?').get(A.id).n, 1);
});

assertNoNetwork();
