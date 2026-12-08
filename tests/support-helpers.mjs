// Helpers for SUPPORT's signed endpoints (B2a). Importing this also loads the network stubs.
//
// The keys are made here, in memory, for this test run only: a fresh Ed25519 pair each time, the
// private half not even extractable. No key of any kind is written to the repo. The portal is
// handed the test PUBLIC key through handle()'s third argument, which the Pages entry point never
// passes (so in Cloudflare only the key in lib/config.mjs counts).
import './nonet.mjs';
import { handle } from '../lib/app.mjs';
import { SIGNATURE_HEADER } from '../lib/signing.mjs';
import { newId } from '../lib/ids.mjs';
import { TABLES } from '../lib/tables.mjs';
import { HOST } from './helpers.mjs';
import { twoTenants, T0 } from './seed.mjs';

export const NOW = Date.parse('2026-12-07T10:00:00.000Z');
export const NOW_ISO = new Date(NOW).toISOString();
export const MINUTE = 60 * 1000;
export const PUBLISH = '/api/support/publish';
export const TRAY = '/api/support/tray';
export const ACK = '/api/support/tray/ack';
export const ROUTES = Object.freeze([PUBLISH, TRAY, ACK]);
export const ALL_TABLES = ['tenants', 'people', 'assets', 'tickets', 'ticket_events', 'quotes', 'tray', 'audit', 'support_nonces', 'support_refusals', 'switches', 'schema_migrations'];

const b64url = (bytes) => Buffer.from(bytes).toString('base64url');

async function makeKeys() {
  const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify']);
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  return { publicKey: b64url(raw), privateKey: pair.privateKey };
}

/** SUPPORT's key pair for this run, and a second pair that is not SUPPORT's. */
export const KEYS = await makeKeys();
export const OTHER_KEYS = await makeKeys();

export const freshNonce = () => {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Buffer.from(bytes).toString('hex');
};

export async function sign(bytes, privateKey = KEYS.privateKey) {
  return b64url(new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, privateKey, bytes)));
}

/** A message for one route, with a fresh nonce and the time now. */
export function message(kind, fields = {}) {
  return { v: 1, kind, portal: HOST, at: NOW_ISO, nonce: freshNonce(), ...fields };
}
export const publishMsg = (tenant, seq, snapshot, extra = {}) => message('publish', { tenant, create: false, seq, snapshot, ...extra });
/** A publish that makes a new tenant, with the id SUPPORT chose for it (a fresh one if not given). */
export const createMsg = (tenant, snapshot, extra = {}) => message('publish', { tenant: tenant ?? newId('tenants'), create: true, seq: 1, snapshot, ...extra });
export const fetchMsg = (tenant, extra = {}) => message('tray-fetch', { tenant, ...extra });
export const ackMsg = (tenant, items, extra = {}) => message('tray-ack', { tenant, items, ...extra });

export const encode = (value) => new TextEncoder().encode(JSON.stringify(value));

/** POSTs a message to a support endpoint, signed by SUPPORT's test key unless told otherwise.
 *  -> { res, status, text, json } */
export async function send(path, msg, opts = {}) {
  const {
    db, env, body, privateKey, signature, headers = {}, contentType = 'application/json',
    now = NOW, supportKey = KEYS.publicKey, method = 'POST', host = HOST, deps,
  } = opts;
  const bytes = body ?? encode(msg);
  const sig = signature !== undefined ? signature : await sign(bytes, privateKey);
  const h = new Headers(headers);
  if (contentType !== null) h.set('content-type', contentType);
  if (sig !== null) h.set(SIGNATURE_HEADER, sig);
  const init = { method, headers: h };
  if (!['GET', 'HEAD'].includes(method)) init.body = bytes;
  const res = await handle(new Request(`https://${host}${path}`, init), env ?? { DB: db }, deps ?? { supportKey, now: () => now });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { res, status: res.status, text, json };
}

/** Two fictional tenants in a migrated database, with the portal open. */
export async function openTwoTenants() {
  const t = await twoTenants();
  t.db.sqlite.exec('UPDATE switches SET portal_off = 0');
  return t;
}

/** A whole snapshot for one fictional business, with fresh ids (or the ones given). */
export function snapshotFor(tag, domain, ids = {}) {
  const id = (table, key = table) => ids[key] ?? newId(table);
  const ticket = id('tickets');
  const ticket2 = id('tickets', 'ticket2');
  return {
    tenant: { name: tag === 'Bakery' ? 'Example Bakery Ltd' : 'Demo Garage', plan_tier: 'care', response_promise: 'A first reply by 8pm the next working day', allowance_month: '2026-12', allowance_minutes: 120, allowance_used_minutes: 45 },
    people: [
      { id: id('people'), name: `${tag} Owner`, email: `owner@${domain}`, role: 'owner', created_at: T0 },
      { id: id('people', 'staff'), name: `${tag} Staff`, email: `staff@${domain}`, role: 'staff', created_at: T0 },
    ],
    assets: [{ id: id('assets'), kind: 'domain', name: domain, address: null, renews_on: '2027-05-01', paid_by: 'js-spec' }],
    tickets: [
      { id: ticket, ref: 'SUP-0001', title: `${tag} booking page slow`, status: 'in-progress', response_window: 'Next working day', updated_at: T0 },
      { id: ticket2, ref: 'SUP-0002', title: `${tag} new menu page`, status: 'quote-sent', updated_at: T0 },
    ],
    ticket_events: [{ id: id('ticket_events'), ticket_id: ticket, at: T0, text: `${tag}: found the cause, fixing it today` }],
    quotes: [{ id: id('quotes'), ticket_id: ticket2, version: 1, title: `${tag} new menu page`, scope: 'One new page', exclusions: 'Photography', price_pence: 15000, valid_until: '2027-01-31', state: 'sent', hash: 'c'.repeat(64), sent_at: T0 }],
  };
}

/** Every row of every table, straight from SQLite: to show that nothing changed at all. */
export function everything(db) {
  const out = {};
  for (const t of ALL_TABLES) {
    const exists = db.sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
    out[t] = exists ? db.sqlite.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all().map((r) => ({ ...r })) : null;
  }
  return out;
}

/** The audit rows, as plain objects without their sequence number. */
export const auditRows = (db) => db.sqlite.prepare('SELECT actor, action, result, tenant_id, person_id, target, target_id, reason FROM audit ORDER BY seq').all().map((r) => ({ ...r }));

/** A tenant's rows in the five snapshot tables, as the snapshot would list them. */
export function viewOf(db, tenantId) {
  const out = {};
  for (const t of ['people', 'assets', 'tickets', 'ticket_events', 'quotes']) {
    out[t] = db.sqlite.prepare(`SELECT * FROM ${t} WHERE tenant_id = ? ORDER BY id`).all(tenantId).map(({ tenant_id: _, ...r }) => ({ ...r }));
  }
  return out;
}

/** A snapshot's rows in the same shape as viewOf (every column present, sorted by id). */
export function expectedView(snapshot) {
  const out = {};
  for (const t of ['people', 'assets', 'tickets', 'ticket_events', 'quotes']) {
    const cols = ['id', ...Object.keys(TABLES[t])];
    out[t] = snapshot[t].map((r) => Object.fromEntries(cols.map((c) => [c, r[c] ?? null]))).sort((a, b) => (a.id < b.id ? -1 : 1));
  }
  return out;
}
