// Shared test helpers. Importing this also loads the network stubs (tests/nonet.mjs).
import './nonet.mjs';
import assert from 'node:assert/strict';
import { handle } from '../lib/app.mjs';
import { SECURITY_HEADERS } from '../lib/headers.mjs';
import { withSwitch } from './fake-d1.mjs';

export const HOST = 'js-spec-support-portal-demo.pages.dev';
export const LIVE_HOST = 'support.jsspec.uk';

/** Calls the portal directly (no server, no socket). -> { res, status, body, db } */
export async function call(path = '/', { method = 'GET', host = HOST, scheme = 'https', env, db, headers } = {}) {
  const database = db ?? withSwitch(0);
  const request = new Request(`${scheme}://${host}${path}`, { method, headers });
  const res = await handle(request, env ?? { DB: database });
  const body = await res.text();
  return { res, status: res.status, body, db: database };
}

/** Every security header, with exactly the expected value. */
export function assertSecure(res, what = '') {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    assert.equal(res.headers.get(name), value, `${name} on ${what}`);
  }
}
