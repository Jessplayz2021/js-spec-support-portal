// The catalogue: every table the query helper (lib/tenancy.mjs) may touch, and every column in
// it with the values it accepts. The helper builds all of its SQL from these names and nothing
// else, so a table or column name can never come from a request. tests/migrations.test.mjs keeps
// this list and the schema (migrations/) identical.
//
// Not here on purpose: switches (the kill switch reads it itself), audit (lib/audit.mjs writes it
// and nothing reads it for a customer), schema_migrations (lib/migrations.mjs). The tenants table
// is described below but reached only through scoped().tenant() and createTenant().

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-\d{2}$/;
const EMAIL = /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/;
const SUP_REF = /^SUP-\d{4,6}$/;
const HASH = /^[0-9a-f]{64}$/;

const spec = (kind, extra, optional) => Object.freeze({ kind, optional: Boolean(optional), ...extra });
export const text = (max, { optional } = {}) => spec('text', { max }, optional);
export const pattern = (re, max, { optional } = {}) => spec('pattern', { re, max }, optional);
export const oneOf = (values, { optional } = {}) => spec('enum', { values: Object.freeze(values) }, optional);
export const int = (min, max, { optional } = {}) => spec('int', { min, max }, optional);
export const ref = (table, { optional } = {}) => spec('ref', { table }, optional);
const time = (o) => pattern(ISO_TIME, 24, o);
const day = (o) => pattern(DAY, 10, o);

export const TENANT_COLUMNS = Object.freeze({
  name: text(120),
  plan_tier: oneOf(['none', 'care', 'care-pro'], { optional: true }),
  response_promise: text(300, { optional: true }),
  allowance_month: pattern(MONTH, 7, { optional: true }),
  allowance_minutes: int(0, 1_000_000, { optional: true }),
  allowance_used_minutes: int(0, 1_000_000, { optional: true }),
});

export const TABLES = Object.freeze({
  people: Object.freeze({
    name: text(120),
    email: pattern(EMAIL, 254),
    role: oneOf(['owner', 'staff']),
    created_at: time(),
  }),
  assets: Object.freeze({
    kind: oneOf(['website', 'domain', 'hosting', 'email', 'other']),
    name: text(120),
    address: text(200, { optional: true }),
    renews_on: day({ optional: true }),
    paid_by: oneOf(['customer', 'js-spec'], { optional: true }),
  }),
  tickets: Object.freeze({
    ref: pattern(SUP_REF, 10),
    title: text(200),
    status: oneOf(['received', 'in-progress', 'waiting-on-you', 'quote-sent', 'resolved', 'closed']),
    response_window: text(200, { optional: true }),
    updated_at: time(),
  }),
  ticket_events: Object.freeze({
    ticket_id: ref('tickets'),
    at: time(),
    text: text(2000),
  }),
  quotes: Object.freeze({
    ticket_id: ref('tickets', { optional: true }),
    version: int(1, 999),
    title: text(200),
    scope: text(4000),
    exclusions: text(4000, { optional: true }),
    price_pence: int(0, 100_000_000),
    valid_until: day(),
    state: oneOf(['sent', 'withdrawn', 'expired']),
    hash: pattern(HASH, 64),
    sent_at: time(),
  }),
  tray: Object.freeze({
    person_id: ref('people'),
    kind: oneOf(['ticket', 'reply', 'quote-decision']),
    ticket_id: ref('tickets', { optional: true }),
    quote_id: ref('quotes', { optional: true }),
    body: text(4000, { optional: true }),
    decision: oneOf(['accept', 'decline'], { optional: true }),
    submitted_at: time(),
    imported_at: time({ optional: true }), // set when SUPPORT confirms it has the item (B2a)
  }),
});

export const TABLE_NAMES = Object.freeze(Object.keys(TABLES));

/** Does this value fit the column? (null or undefined only where the column is optional.) */
export function fits(col, value) {
  if (value === null || value === undefined) return col.optional;
  switch (col.kind) {
    case 'text': return typeof value === 'string' && value.trim().length > 0 && value.length <= col.max;
    case 'pattern': return typeof value === 'string' && value.length <= col.max && col.re.test(value);
    case 'enum': return typeof value === 'string' && col.values.includes(value);
    case 'int': return Number.isSafeInteger(value) && value >= col.min && value <= col.max;
    case 'ref': return typeof value === 'string'; // the helper checks the id and the tenant itself
    default: return false;
  }
}
