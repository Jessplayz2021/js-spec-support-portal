// The portal's audit writer: what happened, to which record, by whom, as ids and codes only.
//
// IDS AND CODES ONLY, NEVER CUSTOMER TEXT. Every field is checked against a fixed list or a
// strict pattern, so a name, an email, a ticket title or anything a customer typed can't fit:
//   at         a UTC time (now, unless given)
//   actor      support (a signed publish or fetch from SUPPORT), person (a signed-in customer),
//              system (the portal itself: migrations, retention)
//   action     from AUDIT_ACTIONS          result   from AUDIT_RESULTS
//   tenant_id  a tenant id, or null        person_id  a person id, or null
//   target     a table name from the catalogue, or null
//   target_id  an id, or null              reason   a code from AUDIT_REASONS, or null
// Any other field, or any value that doesn't fit, is refused (AuditRefused): the entry is not
// written, and the change it describes should be refused with it.
//
// The audit table is append-only (a trigger refuses UPDATE) and never readable by customers: the
// tenant-scoped helper has no way to read it.

import { ID_PATTERN, isIdFor } from './ids.mjs';
import { TABLE_NAMES } from './tables.mjs';

export const AUDIT_ACTORS = Object.freeze(['support', 'person', 'system']);
export const AUDIT_ACTIONS = Object.freeze(['migrate', 'publish', 'fetch', 'create', 'update', 'remove', 'submit', 'decide-quote', 'invite', 'sign-in', 'sign-out', 'revoke']);
export const AUDIT_RESULTS = Object.freeze(['ok', 'refused', 'failed']);
export const AUDIT_REASONS = Object.freeze(['not-found', 'not-allowed', 'invalid', 'closed', 'bad-signature', 'old-sequence', 'replayed', 'expired', 'exists', 'rate-limited']);
export const AUDIT_TARGETS = Object.freeze(['tenants', ...TABLE_NAMES]);
const FIELDS = Object.freeze(['at', 'actor', 'action', 'result', 'tenant_id', 'person_id', 'target', 'target_id', 'reason']);
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const INSERT_SQL = `INSERT INTO audit (${FIELDS.join(', ')}) VALUES (${FIELDS.map((_, i) => `?${i + 1}`).join(', ')})`;

export class AuditRefused extends Error {
  constructor(field) {
    super(`An audit entry didn't pass its checks (${field}).`);
    this.name = 'AuditRefused';
    this.field = field;
    this.status = 500;
  }
}

const refuse = (field) => { throw new AuditRefused(field); };
const fromList = (list, value, field, nullable = false) => {
  if (nullable && (value === null || value === undefined)) return null;
  return typeof value === 'string' && list.includes(value) ? value : refuse(field);
};
const anId = (value, field, check) => {
  if (value === null || value === undefined) return null;
  return check(value) ? value : refuse(field);
};

/** A checked audit row, in FIELDS order. Throws AuditRefused for anything but ids and codes. */
export function auditRow(entry, now = () => new Date().toISOString()) {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) refuse('entry');
  for (const key of Object.keys(entry)) if (!FIELDS.includes(key)) refuse('unknown field');
  const at = entry.at ?? now();
  if (typeof at !== 'string' || !ISO.test(at)) refuse('at');
  const target = fromList(AUDIT_TARGETS, entry.target, 'target', true);
  return [
    at,
    fromList(AUDIT_ACTORS, entry.actor, 'actor'),
    fromList(AUDIT_ACTIONS, entry.action, 'action'),
    fromList(AUDIT_RESULTS, entry.result ?? 'ok', 'result'),
    anId(entry.tenant_id, 'tenant_id', (v) => isIdFor('tenants', v)),
    anId(entry.person_id, 'person_id', (v) => isIdFor('people', v)),
    target,
    anId(entry.target_id, 'target_id', (v) => typeof v === 'string' && ID_PATTERN.test(v) && (target === null || isIdFor(target, v))),
    fromList(AUDIT_REASONS, entry.reason, 'reason', true),
  ];
}

/** A checked entry as a statement, not yet run: for a batch, so the entry is written in the same
 *  transaction as the change it describes (and not at all if that change fails). */
export function auditStatement(db, entry, now) {
  const row = auditRow(entry, now);
  return db.prepare(INSERT_SQL).bind(...row);
}

/** Check and append one entry. Nothing is written if any part doesn't pass. */
export async function writeAudit(db, entry, now) {
  await auditStatement(db, entry, now).run();
}
