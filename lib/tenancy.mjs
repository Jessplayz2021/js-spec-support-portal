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

import { TABLES, TENANT_COLUMNS, fits } from './tables.mjs';
import { isIdFor, newId } from './ids.mjs';
import { writeAudit } from './audit.mjs';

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

/** Creates a tenant (a customer business). The one write that isn't scoped to a tenant, because
 *  the tenant doesn't exist yet: only SUPPORT's signed publish may call it (B2a). -> its new id. */
export async function createTenant(db, values, now = () => new Date().toISOString()) {
  const pairs = checkedValues('tenants', TENANT_COLUMNS, values, { partial: false });
  if (Object.hasOwn(values, 'id')) refuse('tenants: the id is made by the helper');
  const id = newId('tenants');
  const names = ['id', ...pairs.map(([n]) => n), 'created_at'];
  const marks = names.map((_, i) => `?${i + 1}`);
  await run(db.prepare(`INSERT INTO tenants (${names.join(', ')}) VALUES (${marks.join(', ')})`).bind(id, ...pairs.map(([, v]) => v), now()).run());
  return id;
}
