// Random ids: a two-letter kind, an underscore and 128 random bits in hex, from Web Crypto
// (the same in Cloudflare and Node). Nobody can guess another tenant's id, and the kind prefix
// means an id for one table is never accepted for another.

export const ID_PATTERN = /^[a-z]{2}_[0-9a-f]{32}$/;

export const PREFIXES = Object.freeze({
  tenants: 'tn',
  people: 'pe',
  assets: 'as',
  tickets: 'tk',
  ticket_events: 'ev',
  quotes: 'qu',
  tray: 'tr',
});

/** A new random id for a table: e.g. tk_3f2a... (35 characters). */
export function newId(table) {
  const prefix = PREFIXES[table];
  if (!prefix) throw new Error('No id kind for that table.');
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return `${prefix}_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** Is this a well-formed id for that table? (A string, the table's prefix, 32 lower-case hex.) */
export function isIdFor(table, value) {
  return Object.hasOwn(PREFIXES, table) && typeof value === 'string' && ID_PATTERN.test(value) && value.startsWith(`${PREFIXES[table]}_`);
}
