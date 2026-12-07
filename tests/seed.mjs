// Two fictional customers in a migrated fake D1, each with a full set of records:
//   A: Example Bakery Ltd     B: Demo Garage
// Made-up names, .example addresses only.
import { FakeD1 } from './fake-d1.mjs';
import { migrate } from '../lib/migrations.mjs';
import { scoped, createTenant } from '../lib/tenancy.mjs';

export const T0 = '2026-12-01T09:00:00.000Z';
export const HASH_A = 'a'.repeat(64);
export const HASH_B = 'b'.repeat(64);

export async function migrated() {
  const db = new FakeD1();
  await migrate(db);
  return db;
}

async function fill(q, tag, domain) {
  const owner = await q.insert('people', { name: `${tag} Owner`, email: `owner@${domain}`, role: 'owner', created_at: T0 });
  const staff = await q.insert('people', { name: `${tag} Staff`, email: `staff@${domain}`, role: 'staff', created_at: T0 });
  const asset = await q.insert('assets', { kind: 'website', name: `${tag} website`, address: `www.${domain}`, renews_on: '2027-03-01', paid_by: 'customer' });
  const ticket = await q.insert('tickets', { ref: 'SUP-0001', title: `${tag} contact form broken`, status: 'in-progress', response_window: 'Next working day', updated_at: T0 });
  const ticket2 = await q.insert('tickets', { ref: 'SUP-0002', title: `${tag} new page`, status: 'quote-sent', updated_at: T0 });
  const event = await q.insert('ticket_events', { ticket_id: ticket.id, at: T0, text: `${tag}: we are looking at it` });
  const quote = await q.insert('quotes', { ticket_id: ticket2.id, version: 1, title: `${tag} new page`, scope: `${tag} scope`, price_pence: 12000, valid_until: '2027-01-31', state: 'sent', hash: tag === 'Bakery' ? HASH_A : HASH_B, sent_at: T0 });
  const tray = await q.insert('tray', { person_id: owner.id, kind: 'reply', ticket_id: ticket.id, body: `${tag} reply`, submitted_at: T0 });
  return { people: owner.id, staff: staff.id, assets: asset.id, tickets: ticket.id, ticket2: ticket2.id, ticket_events: event.id, quotes: quote.id, tray: tray.id };
}

/** -> { db, A: { id, q, ids }, B: { id, q, ids } } */
export async function twoTenants() {
  const db = await migrated();
  const a = await createTenant(db, { name: 'Example Bakery Ltd', plan_tier: 'care', response_promise: 'A first reply by 8pm the next working day', allowance_month: '2026-12', allowance_minutes: 120, allowance_used_minutes: 30 });
  const b = await createTenant(db, { name: 'Demo Garage', plan_tier: 'care-pro' });
  const qa = scoped(db, a);
  const qb = scoped(db, b);
  return {
    db,
    A: { id: a, q: qa, ids: await fill(qa, 'Bakery', 'bakery.example') },
    B: { id: b, q: qb, ids: await fill(qb, 'Garage', 'garage.example') },
  };
}

/** Every row of every tenant table that belongs to a tenant, straight from SQLite. */
export function rowsOf(db, tenantId) {
  const out = {};
  for (const t of ['tenants', 'people', 'assets', 'tickets', 'ticket_events', 'quotes', 'tray']) {
    const col = t === 'tenants' ? 'id' : 'tenant_id';
    out[t] = db.sqlite.prepare(`SELECT * FROM ${t} WHERE ${col} = ? ORDER BY id`).all(tenantId).map((r) => ({ ...r }));
  }
  return out;
}
