// A published snapshot: one customer's whole view, as SUPPORT sends it (design.md section 12).
// This module only checks it; lib/tenancy.mjs (the query helper) writes it, and calls
// checkSnapshot() itself first, whoever called it.
//
//   { tenant:        { name, plan_tier, response_promise, allowance_month, allowance_minutes,
//                      allowance_used_minutes },
//     people:        [ { id, name, email, role, created_at } ],
//     assets:        [ { id, kind, name, address, renews_on, paid_by } ],
//     tickets:       [ { id, ref, title, status, response_window, updated_at } ],
//     ticket_events: [ { id, ticket_id, at, text } ],
//     quotes:        [ { id, ticket_id, version, title, scope, exclusions, price_pence,
//                        valid_until, state, hash, sent_at } ] }
//
// Exactly these keys, at every level: an unknown key anywhere (tenant_id, a priority, an internal
// note, a seventh table) refuses the whole snapshot. Optional columns may be left out (null).
// Every value is checked against the catalogue (lib/tables.mjs); every id must be the right kind
// and appear once; emails and ticket references must be unique; a timeline entry or quote may only
// point at a ticket in the same snapshot. The tray is never part of a snapshot: customers fill it.
// Refusals name the table and column, never the value.

import { TABLES, TENANT_COLUMNS, fits } from './tables.mjs';
import { isIdFor } from './ids.mjs';

// The most rows of each kind one snapshot may hold (proposed, for Jess: design.md section 12).
export const SNAPSHOT_LIMITS = Object.freeze({ people: 50, assets: 200, tickets: 500, ticket_events: 2000, quotes: 200 });
export const SNAPSHOT_TABLES = Object.freeze(Object.keys(SNAPSHOT_LIMITS));
const SNAPSHOT_KEYS = Object.freeze(['tenant', ...SNAPSHOT_TABLES]);

export class SnapshotRefused extends Error {
  constructor(what) {
    super(`Snapshot refused: ${what}.`);
    this.name = 'SnapshotRefused';
    this.status = 400;
  }
}

const refuse = (what) => { throw new SnapshotRefused(what); };
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

/** -> a new object with every column of the catalogue (null where left out), or a refusal. */
function checkRow(where, columns, row, { withId }) {
  if (!isPlainObject(row)) refuse(`${where}: not an object`);
  for (const key of Object.keys(row)) {
    if (withId && key === 'id') continue;
    if (!Object.hasOwn(columns, key)) refuse(`${where}: unknown field`);
  }
  const out = {};
  if (withId) out.id = row.id;
  for (const [name, col] of Object.entries(columns)) {
    const value = Object.hasOwn(row, name) ? row[name] : null;
    if (!fits(col, value)) refuse(`${where}.${name}`);
    out[name] = value;
  }
  return out;
}

/** Checks a snapshot. -> a frozen copy holding only what was checked. Throws SnapshotRefused. */
export function checkSnapshot(snapshot) {
  if (!isPlainObject(snapshot)) refuse('snapshot');
  const keys = Object.keys(snapshot);
  if (keys.length !== SNAPSHOT_KEYS.length || !SNAPSHOT_KEYS.every((k) => Object.hasOwn(snapshot, k))) refuse('snapshot: fields');

  const out = { tenant: Object.freeze(checkRow('tenant', TENANT_COLUMNS, snapshot.tenant, { withId: false })) };
  for (const table of SNAPSHOT_TABLES) {
    const rows = snapshot[table];
    if (!Array.isArray(rows) || rows.length > SNAPSHOT_LIMITS[table]) refuse(`${table}: rows`);
    const seen = new Set();
    out[table] = Object.freeze(rows.map((row) => {
      const checked = checkRow(table, TABLES[table], row, { withId: true });
      if (!isIdFor(table, checked.id) || seen.has(checked.id)) refuse(`${table}.id`);
      seen.add(checked.id);
      return Object.freeze(checked);
    }));
  }

  const unique = (table, column) => {
    const values = out[table].map((r) => r[column]);
    if (new Set(values).size !== values.length) refuse(`${table}.${column}: repeated`);
  };
  unique('people', 'email');
  unique('tickets', 'ref');

  const tickets = new Set(out.tickets.map((t) => t.id));
  for (const e of out.ticket_events) if (!tickets.has(e.ticket_id)) refuse('ticket_events.ticket_id');
  for (const q of out.quotes) if (q.ticket_id !== null && !tickets.has(q.ticket_id)) refuse('quotes.ticket_id');
  return Object.freeze(out);
}
