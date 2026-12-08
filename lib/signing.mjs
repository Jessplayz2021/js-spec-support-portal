// Checking SUPPORT's signatures (design.md section 12). Web Crypto only (crypto.subtle, Ed25519),
// the same in Cloudflare and Node. The portal holds SUPPORT's PUBLIC key only: it can check a
// signature, never make one, so nothing stolen from Cloudflare can produce a request it accepts.
//
// The signature is over the request body's exact bytes, sent in one header as base64url without
// padding. Every function here answers false or null for anything it doesn't like; none throws.

export const SIGNATURE_HEADER = 'x-support-signature';
const KEY_TEXT = /^[A-Za-z0-9_-]{43}$/; // 32 bytes
const SIGNATURE_TEXT = /^[A-Za-z0-9_-]{86}$/; // 64 bytes
const ED25519 = Object.freeze({ name: 'Ed25519' });

/** Bytes to base64url without padding. */
export function toBase64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** base64url (no padding) to bytes, or null if it isn't exactly that. Canonical only: the last
 *  character's spare bits must be zero, so each value has exactly one spelling (the bytes, written
 *  back out, must give the very same text). */
export function fromBase64url(text, pattern) {
  if (typeof text !== 'string' || !pattern.test(text)) return null;
  try {
    const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    return toBase64url(bytes) === text ? bytes : null;
  } catch {
    return null;
  }
}

/** SUPPORT's public key, ready to check with, or null if it is missing or not a valid key. */
export async function importSupportKey(text) {
  const raw = fromBase64url(text, KEY_TEXT);
  if (!raw || raw.length !== 32) return null;
  try {
    return await crypto.subtle.importKey('raw', raw, ED25519, false, ['verify']);
  } catch {
    return null;
  }
}

/** Does this signature header match these exact bytes under this key? Anything odd is false. */
export async function signatureMatches(key, header, bytes) {
  const signature = fromBase64url(header, SIGNATURE_TEXT);
  if (!key || !signature || signature.length !== 64 || !(bytes instanceof Uint8Array)) return false;
  try {
    return (await crypto.subtle.verify(ED25519, key, signature, bytes)) === true;
  } catch {
    return false;
  }
}
