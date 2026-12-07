// SUPPORT's three endpoints (B2a, design.md section 12). SUPPORT, on Jess's PC, calls them when
// Jess presses Publish or Fetch; the portal never calls SUPPORT. All three are POST, JSON, signed.
//
//   POST /api/support/publish    one customer's whole snapshot (or a new customer)
//   POST /api/support/tray       the customer submissions SUPPORT hasn't confirmed yet
//   POST /api/support/tray/ack   SUPPORT confirms it has these tray items
//
// lib/app.mjs has already checked the address and the kill switch. Then, in this order, failing
// closed at the first doubt, each answer a fixed JSON code that repeats nothing from the request:
//   1. SUPPORT's public key is configured and valid                       else 503 not-ready
//   2. no Origin header: a browser never calls these                     else 403 not-allowed
//   3. Content-Type application/json                                     else 415 wrong-type
//   4. the body is no bigger than the route allows (read with a cap)      else 413 too-large
//   5. the Ed25519 signature matches the body's exact bytes              else 401 bad-signature
//   -- nothing is read from or written to the database before this line, so an unsigned request
//      costs no more than the kill switch read, and leaves no trace --
//   6. the database is at this code's schema version                     else 503 not-ready
//   7. the message: UTF-8 JSON, exactly the fields for this route, v 1, this route's kind, this
//      portal's address, a real time, a well-formed nonce and tenant     else 400 invalid
//   8. its time is within 5 minutes of now, either way                   else 401 expired
//   9. the route's own work (lib/tenancy.mjs). A publish first reads, in this order: the nonce is
//      new (else 409 replayed); for a create, the tenant id isn't taken (else 409 exists); else
//      the tenant exists (else 404 not-found) and the sequence is higher than the last one (else
//      409 old-sequence). Then, in one transaction, the database checks all of that again (two
//      requests can race) and that the snapshot fits the catalogue (else 400 invalid).
// From step 7 on, a refusal is audited (ids and codes only), since only SUPPORT could have sent
// it: once per message (by the SHA-256 of its body), however often it is sent again.

import { DB_BINDING, SUPPORT_PUBLIC_KEY, SIGNED_WINDOW_MS } from './config.mjs';
import { SIGNATURE_HEADER, importSupportKey, signatureMatches } from './signing.mjs';
import { schemaReady } from './migrations.mjs';
import { writeAudit } from './audit.mjs';
import { isIdFor } from './ids.mjs';
import { isRealTime } from './tables.mjs';
import { SnapshotRefused } from './snapshot.mjs';
import {
  scoped, publishSnapshot, publishState, fetchTray, ackTray, firstRefusal, NONCE_PATTERN,
  SupportRefused, QueryRefused, NotFound, TenantRequired,
} from './tenancy.mjs';

export const PUBLISH_MAX_BYTES = 512 * 1024;
export const TRAY_MAX_BYTES = 16 * 1024;
const JSON_TYPE = 'application/json; charset=utf-8';
const ISO_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const JSON_CONTENT_TYPE = /^application\/json\s*(;\s*charset="?utf-8"?\s*)?$/i;

/** The fields each kind of message has: all of them, and nothing else. */
const FIELDS = Object.freeze({
  publish: Object.freeze(['v', 'kind', 'portal', 'at', 'nonce', 'tenant', 'create', 'seq', 'snapshot']),
  'tray-fetch': Object.freeze(['v', 'kind', 'portal', 'at', 'nonce', 'tenant']),
  'tray-ack': Object.freeze(['v', 'kind', 'portal', 'at', 'nonce', 'tenant', 'items']),
});

const reply = (status, value) => new Response(JSON.stringify(value), { status, headers: { 'content-type': JSON_TYPE } });
const refused = (status, error) => reply(status, { error });
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

/** The body's bytes, reading no more than max (+1). -> Uint8Array, or null if it is too big. */
async function readCapped(request, max) {
  const declared = request.headers.get('content-length');
  if (declared !== null && (!/^\d{1,9}$/.test(declared) || Number(declared) > max)) return null;
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.byteLength; }
  return bytes;
}

/** The signed message, if it is exactly right for this route and this portal; else null. */
function readMessage(bytes, kind, host) {
  let msg;
  try {
    msg = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes));
  } catch {
    return null;
  }
  if (!isPlainObject(msg)) return null;
  const fields = FIELDS[kind];
  const keys = Object.keys(msg);
  if (keys.length !== fields.length || !fields.every((f) => Object.hasOwn(msg, f))) return null;
  if (msg.v !== 1 || msg.kind !== kind || msg.portal !== host) return null;
  if (typeof msg.at !== 'string' || !ISO_MS.test(msg.at) || !isRealTime(msg.at)) return null;
  if (typeof msg.nonce !== 'string' || !NONCE_PATTERN.test(msg.nonce)) return null;
  // Every message names its tenant, a new one included: SUPPORT makes the id (decision B2a-3).
  if (!isIdFor('tenants', msg.tenant)) return null;
  if (kind === 'publish') {
    if (typeof msg.create !== 'boolean') return null;
    if (!Number.isSafeInteger(msg.seq) || msg.seq < 1 || (msg.create && msg.seq !== 1)) return null;
  }
  return msg;
}

const ACTIONS = Object.freeze({ publish: 'publish', 'tray-fetch': 'fetch', 'tray-ack': 'update' });

const hex = (buffer) => Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, '0')).join('');

/** An audit entry for a refused signed request, written only the first time this exact body is
 *  refused (firstRefusal), so replaying a captured message can't fill the audit. Never lets a
 *  failure here change the answer. */
async function auditRefusal(db, kind, tenantId, reason, at, bytes) {
  try {
    if (!(await firstRefusal(db, hex(await crypto.subtle.digest('SHA-256', bytes)), at))) return;
    const target = kind === 'publish' ? 'tenants' : 'tray';
    const entry = { actor: 'support', action: ACTIONS[kind], result: 'refused', target, reason, at };
    if (isIdFor('tenants', tenantId)) await scoped(db, tenantId).audit({ ...entry, ...(target === 'tenants' ? { target_id: tenantId } : {}) });
    else await writeAudit(db, entry);
  } catch {
    // The refusal stands whether or not it could be recorded.
  }
}

/** A publish is checked by a read first, so an ordinary refusal never reaches a write, and the
 *  nonce first of all, so the very same message sent again says replayed, whatever else is now
 *  true. The transaction checks every one of these again. */
async function publish(db, msg, at) {
  const state = await publishState(db, msg.tenant, msg.nonce);
  if (state.seen) throw new SupportRefused('replayed', 409);
  if (msg.create) {
    if (state.seq !== null) throw new SupportRefused('exists', 409);
  } else {
    if (state.seq === null) throw new SupportRefused('not-found', 404);
    if (msg.seq <= state.seq) throw new SupportRefused('old-sequence', 409);
  }
  const done = await publishSnapshot(db, { tenantId: msg.tenant, create: msg.create, seq: msg.seq, nonce: msg.nonce, at, snapshot: msg.snapshot });
  return reply(200, { ok: true, tenant: done.tenantId, seq: done.seq });
}

async function trayFetch(db, msg, at) {
  const { items, more } = await fetchTray(db, msg.tenant, { nonce: msg.nonce, at });
  return reply(200, { ok: true, tenant: msg.tenant, items, more });
}

async function trayAck(db, msg, at) {
  const confirmed = await ackTray(db, msg.tenant, msg.items, { nonce: msg.nonce, at });
  return reply(200, { ok: true, tenant: msg.tenant, confirmed });
}

export const SUPPORT_ROUTES = Object.freeze({
  '/api/support/publish': Object.freeze({ kind: 'publish', maxBytes: PUBLISH_MAX_BYTES, work: publish }),
  '/api/support/tray': Object.freeze({ kind: 'tray-fetch', maxBytes: TRAY_MAX_BYTES, work: trayFetch }),
  '/api/support/tray/ack': Object.freeze({ kind: 'tray-ack', maxBytes: TRAY_MAX_BYTES, work: trayAck }),
});

/** Answers one of SUPPORT's requests. deps: { supportKey, now } (tests only; the Pages entry point
 *  never passes them, so the key in lib/config.mjs and the real clock are used). */
export async function handleSupport(route, request, env, url, deps = {}) {
  const { kind, maxBytes, work } = route;
  const key = await importSupportKey(Object.hasOwn(deps, 'supportKey') ? deps.supportKey : SUPPORT_PUBLIC_KEY);
  if (!key) return refused(503, 'not-ready');
  if (request.headers.has('origin')) return refused(403, 'not-allowed');
  if (!JSON_CONTENT_TYPE.test(request.headers.get('content-type') ?? '')) return refused(415, 'wrong-type');
  const bytes = await readCapped(request, maxBytes);
  if (bytes === null) return refused(413, 'too-large');
  if (!(await signatureMatches(key, request.headers.get(SIGNATURE_HEADER), bytes))) return refused(401, 'bad-signature');

  const db = env?.[DB_BINDING];
  if (!db || !(await schemaReady(db))) return refused(503, 'not-ready');
  const nowMs = typeof deps.now === 'function' ? deps.now() : Date.now();
  const at = new Date(nowMs).toISOString();
  const msg = readMessage(bytes, kind, url.host);
  if (!msg) {
    await auditRefusal(db, kind, null, 'invalid', at, bytes);
    return refused(400, 'invalid');
  }
  if (Math.abs(nowMs - Date.parse(msg.at)) > SIGNED_WINDOW_MS) {
    await auditRefusal(db, kind, msg.tenant, 'expired', at, bytes);
    return refused(401, 'expired');
  }
  try {
    return await work(db, msg, at);
  } catch (err) {
    if (err instanceof SupportRefused) {
      await auditRefusal(db, kind, msg.tenant, err.reason, at, bytes);
      return refused(err.status, err.reason);
    }
    if (err instanceof NotFound) {
      await auditRefusal(db, kind, msg.tenant, 'not-found', at, bytes);
      return refused(404, 'not-found');
    }
    if (err instanceof SnapshotRefused || err instanceof QueryRefused || err instanceof TenantRequired) {
      await auditRefusal(db, kind, msg.tenant, 'invalid', at, bytes);
      return refused(400, 'invalid');
    }
    return refused(500, 'failed');
  }
}
