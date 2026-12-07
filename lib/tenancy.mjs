// The tenant-scoped query helper. EVERY query the portal makes about customer data goes through
// here (tests/check.test.mjs fails if any other module but the kill switch, the audit writer and
// the migrator prepares SQL).
//
//   const q = scoped(db, tenantId);   // throws TenantRequired without a well-formed tenant id
//   q.tenant()                         // this tenant's own row
//   q.get(table, id)                   // one row, or null
//   q.list(table, { where, order, desc, limit })
//   q.count(table, where)
//   q.insert(table, values)            // -> the new row
//   q.update(table, id, changes)       // -> true if a row changed
//   q.remove(table, id)                // -> true if a row went
//   q.audit(entry)                     // an audit entry for this tenant (lib/audit.mjs)
//
// How it keeps tenants apart:
// - The tenant id is fixed when scoped() is called (from the session, in B3) and can't be changed
//   afterwards: it lives in a closure, and the returned object is frozen.
// - The helper writes every statement itself. Table and column names come only from the catalogue
//   (lib/tables.mjs); values are always bound, never pasted in. There is no raw SQL method.
// - Every statement binds the tenant as ?1 and every read, update and delete says
//   "tenant_id = ?1" (for the tenants table itself, "id = ?1"). tenant_id anywhere in what the
//   caller passes (values, changes, where, order) is refused.
// - Another tenant's id behaves exactly like an id that doesn't exist: get gives null, list and
//   count give nothing, update and remove give false, and an insert or update that points at
//   another tenant's ticket, quote or person fails with the same NotFound as a made-up id.
// - Keys are (tenant_id, id), so a caller-chosen id that another tenant also uses is a separate row
//   in this tenant: it can't collide with, overwrite or reveal theirs.
// Errors name the table or column, never the value that was passed.

import { TABLES, TENANT_COLUMNS, fits, isRealTime } from './tables.mjs';
import { isIdFor, newId } from './ids.mjs';
import { writeAudit, auditStatement } from './audit.mjs';
import { checkSnapshot, SNAPSHOT_TABLES } from './snapshot.mjs';

export const LIST_LIMIT = 200;

export class TenantRequired extends Error {
  constructor() {
    super('No tenant: a query needs a tenant id.');
    this.name = 'TenantRequired';
    this.status = 500;
  }
}

export class QueryRefused extends Error {
  constructor(what) {
    super(`Refused: ${what}.`);
    this.name = 'QueryRefused';
    this.status = 400;
  }
}

export class NotFound extends Error {
  constructor() {
    super('Not found.');
    this.name = 'NotFound';
    this.status = 404;
  }
}

const refuse = (what) => { throw new QueryRefused(what); };
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

function columnsOf(table) {
  if (typeof table !== 'string' || !Object.hasOwn(TABLES, table)) refuse('unknown table');
  return TABLES[table];
}

/** The selected columns of a table: id and its catalogue columns, never tenant_id. */
const selectList = (columns) => ['id', ...Object.keys(columns)].join(', ');

/** Checks values against the catalogue. -> [[column, value], ...] in a fixed order. */
function checkedValues(table, columns, values, { partial }) {
  if (!isPlainObject(values)) refuse(`${table}: values`);
  for (const key of Object.keys(values)) {
    if (key === 'tenant_id') refuse(`${table}: tenant_id is set by the helper`);
    if (key === 'id') continue;
    if (!Object.hasOwn(columns, key)) refuse(`${table}: unknown column`);
  }
  const out = [];
  for (const [name, col] of Object.entries(columns)) {
    if (partial && !Object.hasOwn(values, name)) continue;
    const value = values[name] ?? null;
    if (!fits(col, value)) refuse(`${table}.${name}`);
    out.push([name, value]);
  }
  if (partial && out.length === 0) refuse(`${table}: nothing to change`);
  return out;
}

/** -> SQL and params for "AND col = ?n" filters, after the tenant (?1) and any earlier params. */
function whereClause(table, columns, where, start) {
  if (where === undefined) return { sql: '', params: [] };
  if (!isPlainObject(where)) refuse(`${table}: where`);
  const parts = [];
  const params = [];
  for (const [name, value] of Object.entries(where)) {
    if (name === 'tenant_id') refuse(`${table}: tenant_id is set by the helper`);
    if (name !== 'id' && !Object.hasOwn(columns, name)) refuse(`${table}: unknown column`);
    if (value === null) { parts.push(`${name} IS NULL`); continue; }
    if (typeof value !== 'string' && !Number.isSafeInteger(value)) refuse(`${table}.${name}: filter value`);
    params.push(value);
    parts.push(`${name} = ?${start + params.length}`);
  }
  return { sql: parts.map((p) => ` AND ${p}`).join(''), params };
}

function translate(err) {
  const message = String(err?.message ?? '');
  if (/FOREIGN KEY/i.test(message)) return new NotFound();
  if (/UNIQUE|PRIMARY KEY/i.test(message)) return new QueryRefused('already exists');
  if (/CHECK constraint|NOT NULL/i.test(message)) return new QueryRefused('a value the database does not accept');
  return new Error('The database could not do that.');
}

async function run(statement) {
  try {
    return await statement;
  } catch (err) {
    throw translate(err);
  }
}

/** A query helper bound to one tenant. Throws TenantRequired without a well-formed tenant id. */
export function scoped(db, tenantId) {
  if (!isIdFor('tenants', tenantId)) throw new TenantRequired();
  if (!db || typeof db.prepare !== 'function') throw new Error('No database.');
  const tid = tenantId;
  const stmt = (sql, ...params) => db.prepare(sql).bind(tid, ...params);

  /** Every ref column with a value must name a row of this tenant: else NotFound. */
  async function checkRefs(columns, pairs) {
    for (const [name, value] of pairs) {
      const col = columns[name];
      if (col.kind !== 'ref' || value === null) continue;
      if (!isIdFor(col.table, value)) throw new NotFound();
      const hit = await run(stmt(`SELECT 1 AS hit FROM ${col.table} WHERE tenant_id = ?1 AND id = ?2`, value).first());
      if (!hit) throw new NotFound();
    }
  }

  async function get(table, id) {
    const columns = columnsOf(table);
    if (!isIdFor(table, id)) return null;
    return run(stmt(`SELECT ${selectList(columns)} FROM ${table} WHERE tenant_id = ?1 AND id = ?2`, id).first());
  }

  async function list(table, { where, order = 'id', desc = false, limit = LIST_LIMIT } = {}) {
    const columns = columnsOf(table);
    if (order !== 'id' && !Object.hasOwn(columns, order)) refuse(`${table}: unknown order column`);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > LIST_LIMIT) refuse(`${table}: limit`);
    const w = whereClause(table, columns, where, 1);
    const sql = `SELECT ${selectList(columns)} FROM ${table} WHERE tenant_id = ?1${w.sql} ORDER BY ${order}${desc === true ? ' DESC' : ''}, id LIMIT ${limit}`;
    const res = await run(stmt(sql, ...w.params).all());
    return res.results ?? [];
  }

  async function count(table, where) {
    const columns = columnsOf(table);
    const w = whereClause(table, columns, where, 1);
    const row = await run(stmt(`SELECT COUNT(*) AS n FROM ${table} WHERE tenant_id = ?1${w.sql}`, ...w.params).first());
    return row?.n ?? 0;
  }

  async function insert(table, values) {
    const columns = columnsOf(table);
    const pairs = checkedValues(table, columns, values, { partial: false });
    const id = values.id ?? newId(table);
    if (!isIdFor(table, id)) refuse(`${table}.id`);
    await checkRefs(columns, pairs);
    const names = ['tenant_id', 'id', ...pairs.map(([n]) => n)];
    const marks = names.map((_, i) => `?${i + 1}`);
    await run(stmt(`INSERT INTO ${table} (${names.join(', ')}) VALUES (${marks.join(', ')})`, id, ...pairs.map(([, v]) => v)).run());
    return get(table, id);
  }

  async function update(table, id, changes) {
    const columns = columnsOf(table);
    const pairs = checkedValues(table, columns, changes, { partial: true });
    if (Object.hasOwn(changes, 'id')) refuse(`${table}: an id can't change`);
    if (!isIdFor(table, id)) return false;
    await checkRefs(columns, pairs);
    const sets = pairs.map(([n], i) => `${n} = ?${i + 3}`);
    const res = await run(stmt(`UPDATE ${table} SET ${sets.join(', ')} WHERE tenant_id = ?1 AND id = ?2`, id, ...pairs.map(([, v]) => v)).run());
    return (res?.meta?.changes ?? 0) > 0;
  }

  async function remove(table, id) {
    columnsOf(table);
    if (!isIdFor(table, id)) return false;
    const res = await run(stmt(`DELETE FROM ${table} WHERE tenant_id = ?1 AND id = ?2`, id).run());
    return (res?.meta?.changes ?? 0) > 0;
  }

  async function tenant() {
    return run(stmt(`SELECT id, ${Object.keys(TENANT_COLUMNS).join(', ')}, snapshot_seq, published_at FROM tenants WHERE id = ?1`).first());
  }

  async function audit(entry) {
    if (isPlainObject(entry) && Object.hasOwn(entry, 'tenant_id')) refuse('audit: tenant_id is set by the helper');
    await writeAudit(db, { ...entry, tenant_id: tid });
  }

  return Object.freeze({ tenantId: tid, tenant, get, list, count, insert, update, remove, audit });
}

/** Creates a tenant (a customer business) with an id the helper makes. The one write that isn't
 *  scoped to a tenant, because the tenant doesn't exist yet. SUPPORT's signed publish makes its
 *  tenants itself, with the id SUPPORT chose (publishSnapshot, create: true; design.md B2a-3);
 *  this one is for B1's tests and the seed data. -> its new id. */
export async function createTenant(db, values, now = () => new Date().toISOString()) {
  const pairs = checkedValues('tenants', TENANT_COLUMNS, values, { partial: false });
  if (Object.hasOwn(values, 'id')) refuse('tenants: the id is made by the helper');
  const id = newId('tenants');
  const names = ['id', ...pairs.map(([n]) => n), 'created_at'];
  const marks = names.map((_, i) => `?${i + 1}`);
  await run(db.prepare(`INSERT INTO tenants (${names.join(', ')}) VALUES (${marks.join(', ')})`).bind(id, ...pairs.map(([, v]) => v), now()).run());
  return id;
}

// ---------------------------------------------------------------------------------------------
// SUPPORT's signed requests (B2a): publish a snapshot, fetch the tray, acknowledge tray items.
// lib/support.mjs checks the signature, the time and the request; these do the database part.
//
// Each one is ONE transaction (a D1 batch: all of it or none of it), and each records its nonce,
// tied to its tenant, before it changes anything. That insert is also the guard: it gives the
// nonce its time only if the tenant exists (and, for an acknowledgement, only if every listed
// item is one of the tenant's), so a guard that fails leaves the time empty and the database
// refuses the row. So in one atomic step: a tenant that doesn't exist (or an item that isn't its)
// fails the request (not-found), a nonce seen before fails it (replayed), and for a publish an
// equal or older sequence fails it (the tenants_sequence_forward trigger), even when two
// requests race. Its audit entry is in the same transaction, and old nonces and refusal
// fingerprints are cleared at the end of it.
//
// Every statement binds the tenant as ?1 and says "tenant_id = ?1" (or "id = ?1" for the tenants
// table), exactly as the scoped helper does. Rows travel as one bound JSON value per table
// (json_each), so a whole snapshot is a fixed, small number of statements whatever its size.

export const NONCE_PATTERN = /^[0-9a-f]{32}$/;
export const NONCE_KEEP_MS = 15 * 60 * 1000;
export const FINGERPRINT_PATTERN = /^[0-9a-f]{64}$/;
export const TRAY_FETCH_LIMIT = 200;
export const TRAY_ACK_LIMIT = 200;
// What a tray fetch hands to SUPPORT: what the customer sent, and nothing else.
export const TRAY_FIELDS = Object.freeze(['id', 'person_id', 'kind', 'ticket_id', 'quote_id', 'body', 'decision', 'submitted_at']);

const ISO_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
// The nonce, with its guard: seen_at is the request's time only if the tenant exists, else NULL,
// which the NOT NULL constraint refuses (GUARD_FAILED).
const NONCE_SQL = 'INSERT INTO support_nonces (nonce, tenant_id, seen_at) VALUES (?2, ?1, (SELECT ?3 FROM tenants WHERE id = ?1))';
// For an acknowledgement, also only if all ?5 of the listed items (?4) are this tenant's.
const ACK_NONCE_SQL = 'INSERT INTO support_nonces (nonce, tenant_id, seen_at) VALUES (?2, ?1, (SELECT ?3 FROM tenants WHERE id = ?1'
  + ' AND (SELECT COUNT(*) FROM tray WHERE tenant_id = ?1 AND id IN (SELECT value FROM json_each(?4))) = ?5))';
const GUARD_FAILED = /NOT NULL constraint failed: support_nonces\.seen_at/i;
const PRUNE_SQL = 'DELETE FROM support_nonces WHERE seen_at < ?1';
const PRUNE_REFUSALS_SQL = 'DELETE FROM support_refusals WHERE seen_at < ?1';
const REFUSAL_SQL = 'INSERT OR IGNORE INTO support_refusals (fingerprint, seen_at) VALUES (?1, ?2) RETURNING fingerprint';
const STATE_SQL = 'SELECT (SELECT snapshot_seq FROM tenants WHERE id = ?1) AS seq, EXISTS (SELECT 1 FROM support_nonces WHERE nonce = ?2) AS seen';
// Rows a snapshot leaves out are removed before the upserts (so a new row can take a removed
// row's email), children first. Tickets go last, after the upserts: by then every timeline entry
// and quote the snapshot keeps has moved to its new ticket (or none), so removing a ticket never
// trips a kept quote's foreign key, and never deletes a kept timeline entry by cascade.
const REMOVE_FIRST = Object.freeze(['ticket_events', 'quotes', 'assets', 'people']);
const REMOVE_LAST = Object.freeze(['tickets']);
// A unique value a row is giving up (a kept row's old email or reference, or a reference held by
// a ticket about to go) is first parked on a value no snapshot can hold: a space is in neither an
// email nor a ticket reference the catalogue accepts. Then emails and references can move from
// row to row, or swap, whatever order the snapshot lists the rows in.
const PARKED = Object.freeze({
  people: Object.freeze({ column: 'email', parked: "'moving ' || id" }),
  tickets: Object.freeze({ column: 'ref', parked: "'SUP-0000 moving ' || id" }),
});

/** A signed request refused by the database itself: reason is an audit code, status the HTTP one. */
export class SupportRefused extends Error {
  constructor(reason, status) {
    super(`Refused (${reason}).`);
    this.name = 'SupportRefused';
    this.reason = reason;
    this.status = status;
  }
}

function supportError(err) {
  const message = String(err?.message ?? '');
  if (/old sequence/.test(message)) return new SupportRefused('old-sequence', 409);
  // The nonce's guard: the only database refusal that may say not-found.
  if (GUARD_FAILED.test(message)) return new SupportRefused('not-found', 404);
  if (/UNIQUE constraint failed: support_nonces/i.test(message)) return new SupportRefused('replayed', 409);
  if (/UNIQUE constraint failed: tenants\.id/i.test(message)) return new SupportRefused('exists', 409);
  // Anything else the database refuses, a foreign key included, is never "not found": the tenant
  // is there (the guard said so), so it is the request that doesn't fit.
  if (/FOREIGN KEY|UNIQUE|PRIMARY KEY|CHECK constraint|NOT NULL/i.test(message)) return new SupportRefused('invalid', 400);
  return new Error('The database could not do that.');
}

/** All of these statements in one transaction, or none of them. -> each statement's result. */
async function inOneTransaction(db, statements) {
  try {
    return await db.batch(statements);
  } catch (err) {
    throw supportError(err);
  }
}

function checkMeta({ nonce, at }) {
  if (typeof nonce !== 'string' || !NONCE_PATTERN.test(nonce)) refuse('nonce');
  if (typeof at !== 'string' || !ISO_MS.test(at) || !isRealTime(at)) refuse('time');
}

/** The statements every signed request ends with: clear nonces and refusal fingerprints older
 *  than 15 minutes. */
function clearOut(db, at) {
  const cutoff = new Date(Date.parse(at) - NONCE_KEEP_MS).toISOString();
  return [db.prepare(PRUNE_SQL).bind(cutoff), db.prepare(PRUNE_REFUSALS_SQL).bind(cutoff)];
}

const upsertSql = (table) => {
  const cols = Object.keys(TABLES[table]);
  const picks = ['id', ...cols].map((c) => `json_extract(value, '$.${c}')`);
  return `INSERT INTO ${table} (tenant_id, id, ${cols.join(', ')}) SELECT ?1, ${picks.join(', ')} FROM json_each(?2) WHERE true`
    + ` ON CONFLICT (tenant_id, id) DO UPDATE SET ${cols.map((c) => `${c} = excluded.${c}`).join(', ')}`;
};
const removeOthersSql = (table) => `DELETE FROM ${table} WHERE tenant_id = ?1 AND id NOT IN (SELECT value FROM json_each(?2))`;
const parkSql = (table, { column, parked }) => `UPDATE ${table} SET ${column} = ${parked} WHERE tenant_id = ?1`
  + ` AND (id, ${column}) NOT IN (SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?2))`;

/** What a publish needs to know before it is tried, read in one go: has its nonce been seen, and
 *  what is the tenant's sequence (null: no such tenant)? Reads only. -> { seen, seq } */
export async function publishState(db, tenantId, nonce) {
  if (!isIdFor('tenants', tenantId)) throw new TenantRequired();
  if (typeof nonce !== 'string' || !NONCE_PATTERN.test(nonce)) refuse('nonce');
  const row = await run(db.prepare(STATE_SQL).bind(tenantId, nonce).first());
  return { seen: row?.seen === 1, seq: row?.seq ?? null };
}

/** Notes a refused signed request by its fingerprint (the SHA-256 of its body, in hex). -> true
 *  the first time that fingerprint is seen since the last clear-out, false after: so a captured
 *  message sent again and again is audited once, not every time. */
export async function firstRefusal(db, fingerprint, at) {
  if (typeof fingerprint !== 'string' || !FINGERPRINT_PATTERN.test(fingerprint)) refuse('fingerprint');
  if (typeof at !== 'string' || !ISO_MS.test(at) || !isRealTime(at)) refuse('time');
  return (await run(db.prepare(REFUSAL_SQL).bind(fingerprint, at).first())) !== null;
}

/** Publishes one tenant's whole snapshot, in one transaction. SUPPORT chooses every tenant's id
 *  (a random tenant id, lib/ids.mjs). create: true makes that tenant (seq must then be 1), and is
 *  refused (exists) if the id is taken, whoever has it: a create never writes over a tenant.
 *  Afterwards the tenant's people, assets, tickets, timeline and quotes are exactly the
 *  snapshot's: rows it leaves out are removed, rows it keeps are updated in place (never deleted
 *  and added again), and emails and ticket references may move between rows in any order. The
 *  tray is never touched. -> { tenantId, seq }.
 *  Throws SnapshotRefused or QueryRefused (bad input), TenantRequired, or SupportRefused. */
export async function publishSnapshot(db, { tenantId, create = false, seq, nonce, at, snapshot }) {
  const snap = checkSnapshot(snapshot);
  checkMeta({ nonce, at });
  if (typeof create !== 'boolean') refuse('create');
  if (!Number.isSafeInteger(seq) || seq < 1 || (create && seq !== 1)) refuse('sequence');
  if (!isIdFor('tenants', tenantId)) throw new TenantRequired();
  if (!db || typeof db.batch !== 'function') throw new Error('No database.');
  const tid = tenantId;
  const bound = (sql, ...params) => db.prepare(sql).bind(tid, ...params);
  const idsOf = (table) => JSON.stringify(snap[table].map((r) => r.id));
  const names = Object.keys(TENANT_COLUMNS);
  const values = names.map((n) => snap.tenant[n]);

  const statements = [];
  if (create) {
    // Its primary key refuses an id that is already a tenant (exists), so nothing is overwritten.
    const marks = names.map((_, i) => `?${i + 2}`);
    const n = names.length;
    statements.push(bound(`INSERT INTO tenants (id, ${names.join(', ')}, snapshot_seq, published_at, created_at) VALUES (?1, ${marks.join(', ')}, ?${n + 2}, ?${n + 3}, ?${n + 3})`, ...values, seq, at));
    statements.push(bound(NONCE_SQL, nonce, at));
  } else {
    statements.push(bound(NONCE_SQL, nonce, at));
    const sets = names.map((name, i) => `${name} = ?${i + 4}`);
    statements.push(bound(`UPDATE tenants SET snapshot_seq = ?2, published_at = ?3, ${sets.join(', ')} WHERE id = ?1`, seq, at, ...values));
    for (const table of REMOVE_FIRST) statements.push(bound(removeOthersSql(table), idsOf(table)));
    for (const [table, park] of Object.entries(PARKED)) {
      statements.push(bound(parkSql(table, park), JSON.stringify(snap[table].map((r) => [r.id, r[park.column]]))));
    }
  }
  for (const table of SNAPSHOT_TABLES) {
    if (snap[table].length > 0) statements.push(bound(upsertSql(table), JSON.stringify(snap[table])));
  }
  if (!create) for (const table of REMOVE_LAST) statements.push(bound(removeOthersSql(table), idsOf(table)));
  statements.push(auditStatement(db, { actor: 'support', action: 'publish', tenant_id: tid, target: 'tenants', target_id: tid }, () => at));
  statements.push(...clearOut(db, at));
  await inOneTransaction(db, statements);
  return { tenantId: tid, seq };
}

/** Hands SUPPORT the tray items it hasn't confirmed yet, oldest first: TRAY_FIELDS only, this
 *  tenant only. -> { items, more } (more: there are further items for another fetch). */
export async function fetchTray(db, tenantId, { nonce, at }) {
  if (!isIdFor('tenants', tenantId)) throw new TenantRequired();
  checkMeta({ nonce, at });
  if (!db || typeof db.batch !== 'function') throw new Error('No database.');
  const bound = (sql, ...params) => db.prepare(sql).bind(tenantId, ...params);
  const results = await inOneTransaction(db, [
    bound(NONCE_SQL, nonce, at),
    bound(`SELECT ${TRAY_FIELDS.join(', ')} FROM tray WHERE tenant_id = ?1 AND imported_at IS NULL ORDER BY submitted_at, id LIMIT ${TRAY_FETCH_LIMIT + 1}`),
    auditStatement(db, { actor: 'support', action: 'fetch', tenant_id: tenantId, target: 'tray' }, () => at),
    ...clearOut(db, at),
  ]);
  const rows = (results[1]?.results ?? []).map((row) => Object.fromEntries(TRAY_FIELDS.map((f) => [f, row[f] ?? null])));
  return { items: rows.slice(0, TRAY_FETCH_LIMIT), more: rows.length > TRAY_FETCH_LIMIT };
}

/** SUPPORT confirms it has these tray items: each one not yet confirmed gets imported_at (one
 *  already confirmed keeps its first time). All or nothing: if any id isn't one of this tenant's
 *  tray items, not-found and nothing changes. That check is the nonce's guard, inside the same
 *  transaction, so an item removed meanwhile can't slip past it. -> how many were newly
 *  confirmed (0 when SUPPORT confirms the same items again). */
export async function ackTray(db, tenantId, ids, { nonce, at }) {
  if (!isIdFor('tenants', tenantId)) throw new TenantRequired();
  checkMeta({ nonce, at });
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > TRAY_ACK_LIMIT) refuse('tray: items');
  if (!ids.every((id) => isIdFor('tray', id)) || new Set(ids).size !== ids.length) refuse('tray: items');
  if (!db || typeof db.batch !== 'function') throw new Error('No database.');
  const bound = (sql, ...params) => db.prepare(sql).bind(tenantId, ...params);
  const list = JSON.stringify(ids);
  const results = await inOneTransaction(db, [
    bound(ACK_NONCE_SQL, nonce, at, list, ids.length),
    bound('UPDATE tray SET imported_at = ?3 WHERE tenant_id = ?1 AND imported_at IS NULL AND id IN (SELECT value FROM json_each(?2)) RETURNING id', list, at),
    auditStatement(db, { actor: 'support', action: 'update', tenant_id: tenantId, target: 'tray' }, () => at),
    ...clearOut(db, at),
  ]);
  return results[1]?.results?.length ?? 0;
}
