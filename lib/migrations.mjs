// The migrations, in order, with each one's SQL. Cloudflare Functions can't read files, so the
// text lives here; migrations/*.sql hold the same text for reading and for the D1 console, and
// tests/migrations.test.mjs fails if the two ever differ.
//
// Every migration ends by recording itself in schema_migrations (recordLine below), so pasting a
// file into the D1 console by hand and running migrate() leave exactly the same database.
//
// migrate(db) is forward-only: it creates schema_migrations if needed, applies every migration
// newer than the database's version in order, each in one transaction (a D1 batch: all of it or
// none of it, its own record included), and refuses a database newer than this code. It never
// edits, reruns or rolls back a migration that has run.

export class MigrationRefused extends Error {
  constructor(reason) {
    super('The database schema could not be brought up to date (' + reason + ').');
    this.name = 'MigrationRefused';
    this.reason = reason;
  }
}

const M0001_INIT = `-- 0001_init (B1): the portal's first schema. Forward-only: never edit this file once it is merged;
-- add 0002 instead. lib/migrations.mjs carries the same text (a test keeps them identical), and
-- migrate() applies it in one transaction, recording it in schema_migrations.
--
-- Tenancy: every tenant table's primary key is (tenant_id, id). The same id in two tenants is two
-- different rows, so an insert can never collide with, or reveal, another tenant's row. A child
-- row points at its parent with tenant_id inside the foreign key, so not even raw SQL can tie one
-- tenant's timeline to another tenant's ticket. Ids are random (lib/ids.mjs).
--
-- Customer-safe data only (docs/design.md section 6). No column for internal notes, triage,
-- internal priority, email subjects, Gmail links, IDM numbers, passwords or payment details.

-- The kill switch (lib/killswitch.mjs). One row. It starts CLOSED: Jess opens it with
--   UPDATE switches SET portal_off = 0;
CREATE TABLE switches (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  portal_off INTEGER NOT NULL DEFAULT 1 CHECK (portal_off IN (0, 1))
);
INSERT INTO switches (id, portal_off) VALUES (1, 1);

-- One row per customer business. Published from SUPPORT.
CREATE TABLE tenants (
  id TEXT PRIMARY KEY CHECK (length(id) = 35),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  plan_tier TEXT CHECK (plan_tier IN ('none', 'care', 'care-pro')),
  response_promise TEXT CHECK (length(response_promise) <= 300),
  allowance_month TEXT CHECK (length(allowance_month) = 7),
  allowance_minutes INTEGER CHECK (allowance_minutes >= 0),
  allowance_used_minutes INTEGER CHECK (allowance_used_minutes >= 0),
  snapshot_seq INTEGER NOT NULL DEFAULT 0 CHECK (snapshot_seq >= 0),
  published_at TEXT,
  created_at TEXT NOT NULL
);

-- The people at a customer who may sign in (from B3), with their role.
CREATE TABLE people (
  tenant_id TEXT NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id TEXT NOT NULL CHECK (length(id) = 35),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  email TEXT NOT NULL CHECK (length(email) BETWEEN 3 AND 254),
  role TEXT NOT NULL CHECK (role IN ('owner', 'staff')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, email)
);

-- Their sites, domains and other things with renewals.
CREATE TABLE assets (
  tenant_id TEXT NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id TEXT NOT NULL CHECK (length(id) = 35),
  kind TEXT NOT NULL CHECK (kind IN ('website', 'domain', 'hosting', 'email', 'other')),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  address TEXT CHECK (length(address) <= 200),
  renews_on TEXT CHECK (length(renews_on) = 10),
  paid_by TEXT CHECK (paid_by IN ('customer', 'js-spec')),
  PRIMARY KEY (tenant_id, id)
);

-- Their tickets: the customer-safe title and status only.
CREATE TABLE tickets (
  tenant_id TEXT NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id TEXT NOT NULL CHECK (length(id) = 35),
  ref TEXT NOT NULL CHECK (ref GLOB 'SUP-[0-9][0-9][0-9][0-9]*'),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  status TEXT NOT NULL CHECK (status IN ('received', 'in-progress', 'waiting-on-you', 'quote-sent', 'resolved', 'closed')),
  response_window TEXT CHECK (length(response_window) <= 200),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, ref)
);

-- The customer-safe timeline of a ticket, in the same tenant as its ticket.
CREATE TABLE ticket_events (
  tenant_id TEXT NOT NULL,
  id TEXT NOT NULL CHECK (length(id) = 35),
  ticket_id TEXT NOT NULL,
  at TEXT NOT NULL,
  text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 2000),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES tickets (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX ticket_events_by_ticket ON ticket_events (tenant_id, ticket_id, at);

-- Each quote version sent to them. A decision is tied to one version and its hash (B6).
CREATE TABLE quotes (
  tenant_id TEXT NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id TEXT NOT NULL CHECK (length(id) = 35),
  ticket_id TEXT,
  version INTEGER NOT NULL CHECK (version BETWEEN 1 AND 999),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  scope TEXT NOT NULL CHECK (length(scope) BETWEEN 1 AND 4000),
  exclusions TEXT CHECK (length(exclusions) <= 4000),
  price_pence INTEGER NOT NULL CHECK (price_pence >= 0),
  valid_until TEXT NOT NULL CHECK (length(valid_until) = 10),
  state TEXT NOT NULL CHECK (state IN ('sent', 'withdrawn', 'expired')),
  hash TEXT NOT NULL CHECK (length(hash) = 64),
  sent_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES tickets (tenant_id, id)
);

-- What customers sent, waiting for Jess to fetch and review. Untrusted text. Tray items must
-- survive a republish, so their links to people, tickets and quotes are checked by the query
-- helper when they are written (in the same tenant), not by foreign keys.
CREATE TABLE tray (
  tenant_id TEXT NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id TEXT NOT NULL CHECK (length(id) = 35),
  person_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('ticket', 'reply', 'quote-decision')),
  ticket_id TEXT,
  quote_id TEXT,
  body TEXT CHECK (length(body) <= 4000),
  decision TEXT CHECK (decision IN ('accept', 'decline')),
  submitted_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX tray_by_time ON tray (tenant_id, submitted_at);

-- The audit: ids and codes only (lib/audit.mjs refuses anything else). Never readable by
-- customers. Kept when a tenant goes (12 months, ids only), so tenant_id has no foreign key.
-- Append-only: an UPDATE is refused. Deleting old rows is retention's job (B7).
CREATE TABLE audit (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  result TEXT NOT NULL,
  tenant_id TEXT,
  person_id TEXT,
  target TEXT,
  target_id TEXT,
  reason TEXT
);
CREATE INDEX audit_by_tenant ON audit (tenant_id, seq);
CREATE TRIGGER audit_append_only BEFORE UPDATE ON audit
BEGIN
  SELECT RAISE(ABORT, 'audit is append-only');
END;

-- Which migrations have run. Every migration ends by recording itself, so pasting this file into
-- the D1 console by hand and running migrate() give exactly the same database.
CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL);
INSERT INTO schema_migrations (version, name, applied_at) VALUES (1, '0001_init', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
`;

const M0002_PUBLISH = `-- 0002_publish (B2a): what SUPPORT's signed publish, tray fetch and acknowledgement need.
-- Forward-only: never edit this file once it is merged; add 0003 instead. lib/migrations.mjs
-- carries the same text (a test keeps them identical). Paste it into the D1 console after 0001;
-- until the database has it, the support endpoints answer 503 "not-ready" and change nothing.

-- Every signed request's nonce, kept 15 minutes (the 5-minute window either side, with room to
-- spare). Each publish, fetch or acknowledgement inserts its nonce in the same transaction as its
-- change, so a nonce seen before fails the whole request. The insert gives seen_at a value only
-- if the tenant exists (lib/tenancy.mjs), so a request for one that doesn't changes nothing
-- either. Not customer data: never readable by customers, and the tenant-scoped helper has no
-- way to read it.
CREATE TABLE support_nonces (
  nonce TEXT PRIMARY KEY CHECK (length(nonce) = 32),
  tenant_id TEXT REFERENCES tenants (id) ON DELETE SET NULL,
  seen_at TEXT NOT NULL
);
CREATE INDEX support_nonces_by_time ON support_nonces (seen_at);

-- Signed requests already refused and audited, by the SHA-256 of the body (hex), so a captured
-- message sent again and again is audited once, not every time. Cleared with the nonces. Not
-- customer data, and never readable by customers.
CREATE TABLE support_refusals (
  fingerprint TEXT PRIMARY KEY CHECK (length(fingerprint) = 64),
  seen_at TEXT NOT NULL
);
CREATE INDEX support_refusals_by_time ON support_refusals (seen_at);

-- A tenant's snapshot sequence only goes forward. An equal or older one aborts the publish it is
-- part of, all of it, even when two publishes race each other.
CREATE TRIGGER tenants_sequence_forward BEFORE UPDATE OF snapshot_seq ON tenants
WHEN NEW.snapshot_seq <= OLD.snapshot_seq
BEGIN
  SELECT RAISE(ABORT, 'old sequence');
END;

-- When SUPPORT confirmed it has a tray item. The item stays (30 days, removed by retention in B7);
-- a fetch only hands out items not yet confirmed.
ALTER TABLE tray ADD COLUMN imported_at TEXT;

INSERT INTO schema_migrations (version, name, applied_at) VALUES (2, '0002_publish', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
`;

export const MIGRATIONS = Object.freeze([
  Object.freeze({ version: 1, name: '0001_init', sql: M0001_INIT }),
  Object.freeze({ version: 2, name: '0002_publish', sql: M0002_PUBLISH }),
]);

export const TRACKING_SQL = 'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)';
const CURRENT_SQL = 'SELECT MAX(version) AS version FROM schema_migrations';

/** A migration's SQL as single statements: comments dropped, split at the semicolon that ends a
 *  line, except inside a CREATE TRIGGER ... BEGIN ... END block, which stays one statement. */
export function splitSql(sql) {
  const statements = [];
  let current = [];
  let inTrigger = false;
  for (const raw of sql.split(/\r?\n/)) {
    const line = raw.replace(/--.*$/, '').trimEnd();
    if (!line.trim()) continue;
    current.push(line);
    if (/^CREATE TRIGGER\b/i.test(line.trim())) inTrigger = true;
    const ends = inTrigger ? /^END;$/i.test(line.trim()) : line.endsWith(';');
    if (ends) {
      statements.push(current.join('\n').replace(/;$/, ''));
      current = [];
      inTrigger = false;
    }
  }
  if (current.length) throw new MigrationRefused('unterminated-statement');
  return statements;
}

/** The statement a migration must end with: it records itself (so a hand-pasted file counts). */
export const recordLine = (m) => `INSERT INTO schema_migrations (version, name, applied_at) VALUES (${m.version}, '${m.name}', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;

/** Bring the database up to date. -> { from, to, applied: [versions] } */
export async function migrate(db) {
  await db.prepare(TRACKING_SQL).run();
  const row = await db.prepare(CURRENT_SQL).first();
  const from = Number.isSafeInteger(row?.version) ? row.version : 0;
  const latest = MIGRATIONS[MIGRATIONS.length - 1].version;
  if (from > latest) throw new MigrationRefused('database-newer-than-code');
  const applied = [];
  for (const m of MIGRATIONS) {
    if (m.version <= from) continue;
    const statements = splitSql(m.sql);
    if (statements[statements.length - 1] !== recordLine(m)) throw new MigrationRefused('migration-does-not-record-itself');
    await db.batch(statements.map((s) => db.prepare(s)));
    applied.push(m.version);
  }
  return { from, to: Math.max(from, latest), applied };
}

/** Is the database exactly at this code's version? Read-only: it never migrates anything. Any
 *  doubt (no table, an error, an older or newer database) is false, so the caller fails closed. */
export async function schemaReady(db) {
  try {
    const row = await db.prepare(CURRENT_SQL).first();
    return row?.version === MIGRATIONS[MIGRATIONS.length - 1].version;
  } catch {
    return false;
  }
}
