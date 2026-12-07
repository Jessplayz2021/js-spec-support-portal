-- 0002_publish (B2a): what SUPPORT's signed publish, tray fetch and acknowledgement need.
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
