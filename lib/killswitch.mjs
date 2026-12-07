// The emergency stop (decision PB14, design.md "The kill switch").
//
// Every request reads one row from D1 before anything else is read or written:
//   SELECT portal_off FROM switches WHERE id = 1
// The portal is open only when that read succeeds, in time, and says exactly 0 (the number).
// Everything else closes it: no database bound, no switches table yet, no row, a read that throws
// or rejects, a read that takes longer than SWITCH_TIMEOUT_MS, null, a string, any other number.
// That is "failing closed": if the portal can't tell whether it may open, it stays shut.
//
// Jess turns it off from any browser, in the Cloudflare dashboard's D1 console:
//   UPDATE switches SET portal_off = 1;
// It works from the next request: nothing caches the answer, not even within one isolate.

import { DB_BINDING } from './config.mjs';

export const SWITCH_SQL = 'SELECT portal_off FROM switches WHERE id = 1';
export const SWITCH_TIMEOUT_MS = 2000;
const TIMED_OUT = Symbol('timed-out');

/** -> { open: boolean, reason } where reason is a fixed code, never anything the database said. */
export async function portalState(env, { timeoutMs = SWITCH_TIMEOUT_MS } = {}) {
  const closed = (reason) => ({ open: false, reason });
  let timer;
  try {
    const db = env?.[DB_BINDING];
    if (!db || typeof db.prepare !== 'function') return closed('no-database');
    const timeout = new Promise((resolve) => { timer = setTimeout(resolve, timeoutMs, TIMED_OUT); });
    const read = Promise.resolve().then(() => db.prepare(SWITCH_SQL).first());
    const row = await Promise.race([read, timeout]);
    if (row === TIMED_OUT) return closed('timeout');
    if (row === null || typeof row !== 'object') return closed('no-switch');
    if (row.portal_off === 0) return { open: true, reason: 'open' };
    if (row.portal_off === 1) return closed('switched-off');
    return closed('bad-value');
  } catch {
    return closed('unreadable');
  } finally {
    clearTimeout(timer);
  }
}
