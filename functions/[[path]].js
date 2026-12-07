// Cloudflare Pages Functions entry point. public/_routes.json sends every request here, and this
// file hands it to lib/app.mjs, which decides everything: the address check, the kill switch,
// the route allowlist and the security headers. Keep this file this small: nothing else may live
// in functions/, so there is exactly one way in.
import { handle } from '../lib/app.mjs';

export function onRequest(context) {
  return handle(context.request, context.env);
}
