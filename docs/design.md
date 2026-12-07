# Design note and threat model: JS SPEC // SUPPORT portal

Status: **DEMO only.** Made-up businesses and made-up data. No real customer is invited until the go-live gate (section 9) is met and Jess says yes.

This note is the portal's design and its full threat model. It is written for this public repo: it describes how the portal works and what protects it, and names nothing private. Security must never depend on this repo being secret.

## 1. What the portal is

JS SPEC // SUPPORT is Jess's private support desk for JS Spec SERVICES customers. It runs on Jess's PC, holds the real data and never accepts a connection from the internet.

The portal is a small, separate service at **support.jsspec.uk** where a customer can:

- see their tickets and how each one is going (a customer-safe title, status and timeline);
- see their Care plan and how much of this month's allowance is used;
- see their sites and renewals;
- see a quote waiting for them, and accept or decline that exact version;
- open a ticket or reply to one.

The portal holds only what customers may see. SUPPORT stays in charge: the portal shows only what Jess publishes, and anything a customer sends waits in a tray until Jess has looked at it. Email still works for anyone who would rather use it.

## 2. The trust boundary

```
 Jess's PC (private)                                Internet
 SUPPORT, real data   -- Publish, signed ------>  support.jsspec.uk (Pages + D1)  <-- customers
 notes, audit         <-- Fetch, signed --------  customer views + intake tray       (passkeys)
 (the PC only ever calls out, and only when Jess presses a button)
```

- **The PC never listens publicly.** SUPPORT makes outbound calls only, only to the one pinned portal address, and only when Jess presses Publish or Fetch. There is no public proxy to the PC or to any other JS Spec app.
- **The portal never calls the PC**, and never calls anything else either: it makes no outbound network calls.
- **The portal holds SUPPORT's public key only** (from B2a, section 12). Stealing everything in Cloudflare can't produce an update the portal would accept.

## 3. Where it runs

Cloudflare Pages with Pages Functions and a D1 database, on the free tier (decision PB2). Static files are free and unlimited; Functions and D1 have daily free limits far above what a handful of customers uses.

- **One way in.** `public/_routes.json` sends every request to one function, `functions/[[path]].js`, which hands it to `lib/app.mjs`. There are no static files that could bypass the checks.
- **Web APIs only.** The code uses Request, Response, URL, Headers and Web Crypto, so it runs the same in Cloudflare and under Node's test runner.
- **No npm dependencies, no build step.** Cloudflare bundles the function from the repo as it is.
- **The D1 binding is `DB`.** It is set in the Pages project by Jess; no database ID or token is in this repo.

### Pages projects

| Project | Address | Data |
|---|---|---|
| `js-spec-support-portal-demo` | `js-spec-support-portal-demo.pages.dev` | its own D1, made-up businesses only |
| the live project (go-live, later) | `support.jsspec.uk` | its own D1 |

Both run the same code from `main`. The live project and the CNAME can be created early: until its D1 has a `switches` row saying 0, it shows the closed page.

## 4. What every request goes through (B0)

In this order, always (`lib/app.mjs`):

1. **The address.** `https` and one of the allowed host names (`lib/config.mjs`) only. Anything else gets **421** and nothing is read: another `pages.dev` name, a preview deployment, a raw IP, a port, plain `http`. So the `pages.dev` address can't stay open behind the real one, and deleting the CNAME really does take the portal off the internet.
2. **The kill switch** (section 5). Closed, or unreadable: **503** for everything. Nothing else is read or written.
3. **The route allowlist.** Exact paths only; anything else is **404**. B0 serves `/` (a holding page) and `/app.css`, read-only: anything but GET and HEAD is **405**. Under `/api/` the 404 and 503 answers are JSON. B2a adds SUPPORT's three endpoints (section 12): POST only, anything else a JSON **405**.
4. **Security headers on every response** (`lib/headers.mjs`), errors included. `public/_headers` repeats them for anything Cloudflare might serve itself; a test keeps the two identical.
5. **A failure anywhere** gives a plain 500 page that repeats nothing from the request.

### The security headers

| Header | Value | Why |
|---|---|---|
| Content-Security-Policy | `default-src 'none'`; scripts, styles, images, fonts, connections and forms from the portal itself only; `base-uri`, `object-src`, `frame-src` and `frame-ancestors` `'none'`; Trusted Types required with no policy allowed; `upgrade-insecure-requests` | No inline script or style, no eval, nothing from anywhere else, no framing. A bug that assigns a string to `innerHTML` is blocked by the browser |
| Strict-Transport-Security | `max-age=31536000` | One year, this exact name only: no `includeSubDomains`, no preload |
| X-Frame-Options | `DENY` | Clickjacking, for older browsers too |
| X-Content-Type-Options | `nosniff` | A response is only ever what its type says |
| Referrer-Policy | `no-referrer` | No portal address leaks to another site |
| Permissions-Policy | camera, microphone, location, payment, USB and the rest off | The portal needs none of them |
| Cross-Origin-Opener-Policy / -Resource-Policy | `same-origin` | Another site can't hold a window handle or load the portal's responses |
| Origin-Agent-Cluster | `?1` | Its own process where the browser supports it |
| Cache-Control | `no-store` | Nothing cached, so a customer's view never lingers and the kill switch shows at once |
| X-Robots-Tag | `noindex, nofollow` | Never in search results |

Pages are built from text: every string is escaped, no page has a script, an inline style or an event attribute, and no page repeats anything from the request (path, query or header).

## 5. The kill switch (decision PB14)

One action from any browser, needing only Jess's Cloudflare login: not the Hub, Claude, Loki, Strict Dad, IDM or the PC.

- **The switch.** A one-row table in D1: `switches (id = 1, portal_off)`. Every request reads it first (`lib/killswitch.mjs`).
- **Open only on an exact 0.** The read must succeed, in time (2 seconds), and give the number 0. Anything else closes the portal: no database bound, no table yet, no row, a read that fails or never answers, null, a string, any other number.
- **Closed means closed.** Every page is the closed page ("The portal is closed for now. Please email us as usual."), `/api/` answers 503 JSON, and nothing else is read or written. The closed page links no stylesheet, so it works even when nothing else does.
- **No caching.** The switch is read on every request, so a change works from the very next one, with no deploy.
- **It starts closed.** B1's first migration creates the row with `portal_off = 1`. Jess opens the demo when ready.

To close it, in the Cloudflare dashboard: Workers & Pages, D1, the database, Console:

```sql
UPDATE switches SET portal_off = 1;
```

To open it again: the same with `0`.

**The backup stop:** delete the `support` CNAME at the DNS provider. Because the portal refuses every other address, nothing stays reachable. Later increments add more: `DELETE FROM sessions;` signs everyone out (B3), and SUPPORT's "Portal sync off" stops Publish and Fetch (B2b).

## 6. What the portal holds (B1)

- **Published from SUPPORT, customer-safe only:** the business name; each person's name, email and role; plan tier and the published response promise; allowance used and left this month; assets (kind, name, address, renewal, who pays); tickets (SUP- reference, customer-safe title, customer status, customer-safe timeline, response window, last updated); quote versions sent to them.
- **Created in the portal:** submissions waiting in the tray; an audit of ids and codes only. From B3: passkey public keys and sessions.
- **Never sent to the portal:** internal notes and timeline entries, triage, internal priority (P0 to P4), the email's subject or summary, Gmail links, time notes, handoff drafts, IDM numbers, engineering evidence, other customers' anything. No field exists for passwords or payment details.

### Tables

| Table | Holds | Tenant-scoped |
|---|---|---|
| `tenants` | one row per customer business | is the tenant |
| `people` | name, email, role (owner or staff) | yes |
| `assets` | kind, name, address, renewal, who pays | yes |
| `tickets` | SUP- reference, title, customer status, response window, last updated | yes |
| `ticket_events` | the customer-safe timeline | yes, and tied to its ticket in the same tenant |
| `quotes` | each version sent: scope, exclusions, price, valid until, state, hash | yes |
| `tray` | what customers sent: a new ticket, a reply, a quote decision | yes |
| `audit` | ids and codes only | records the tenant id; never readable by customers |
| `switches` | the kill switch | no (one row) |
| `schema_migrations` | which migrations have run | no |
| `support_nonces` | each signed request's nonce, 15 minutes (B2a, section 12) | records the tenant id; never readable by customers |
| `support_refusals` | the SHA-256 of each refused signed request's body, 15 minutes (B2a, section 12) | no; never readable by customers |

**Every tenant table's key is `(tenant_id, id)`.** The same id in two tenants is two different rows, so an insert can never collide with, or reveal, another tenant's row. A timeline entry or a quote points at its ticket with a foreign key that includes `tenant_id`, so even raw SQL can't tie one tenant's timeline to another tenant's ticket. Tray items must survive a republish, so their links (to a person, a ticket, a quote) are checked by the helper when they are written, in the same tenant, instead of by foreign keys.

**Every query goes through one helper** (`lib/tenancy.mjs`, B1). `scoped(db, tenantId)` refuses to exist without a well-formed tenant id. The helper builds every statement itself from a fixed list of tables and columns, always adds `tenant_id = ?` bound to that tenant, never accepts raw SQL, and refuses `tenant_id` anywhere in what the caller passes. Another tenant's id behaves exactly like an id that doesn't exist. A test fails if any other module prepares SQL.

**Migrations** (`migrations/*.sql`, the same text in `lib/migrations.mjs`) are numbered, forward-only and applied in one transaction each. Each ends by recording itself in `schema_migrations`, so pasting a file into the D1 console by hand and running `migrate()` give the same database. A database newer than the code is refused, never "fixed".

**The audit** (`lib/audit.mjs`) takes a time, an actor (support, person or system), an action, a result, a tenant id, a person id, a target table, a target id and a reason code, each from a fixed list or an id pattern. Anything else is refused and nothing is written. A trigger makes the table append-only (retention deletes old rows in B7).

## 7. Accounts and roles (B3 onwards)

- **Passkeys only, invite only** (PB6). No passwords. Jess creates an invite in SUPPORT for a named person at a named customer with a role; it works once, lasts 72 hours, and is bound to that person. The role lives on the server, never in the link.
- **Recovery is a new invite.** No email-based way in for an attacker.
- **Sessions:** an opaque token in a `__Host-` cookie (Secure, HttpOnly, SameSite=Strict), stored only as its SHA-256 hash; 8 hours idle, 7 days at most (PB12); revoking ends them at once.
- **Jess never signs in to the portal.** Admin stays on the PC.

| | Customer owner | Customer staff |
|---|---|---|
| Their tickets, customer-safe timeline and status | Yes | Yes |
| Plan and Care allowance used | Yes | Yes |
| Assets and renewals | Yes | Yes |
| Quotes | Yes | Read only |
| Open a ticket, reply | Yes | Yes |
| Accept or decline a quote (that exact version) | Yes | No |
| Add or remove people | Asks Jess | No |
| Another customer, internal notes, priority, IDM | Never | Never |

The server checks every read and write; hiding a button is not access control. Customers describe impact; they never set a priority.

## 8. Threat model

### What is worth protecting

1. Each customer's data, from every other customer (confidentiality between tenants).
2. Anything internal to SUPPORT (it must never reach the portal at all).
3. The integrity of what customers see: only Jess's published updates.
4. Customers' accounts (from B3).
5. The deploy path: only reviewed code goes live.
6. Jess's PC and its data.

### Who might attack

- **A customer** (owner or staff) curious about, or hostile to, another customer.
- **An outsider** on the internet: guessing, scanning, phishing, spamming forms.
- **A hijacked sibling subdomain** of `jsspec.uk`, trying cookie or same-site tricks.
- **Someone who steals a Cloudflare dump** (the D1 database or the deployed code).
- **A compromised or mistaken agent** with write access to this repo.
- **Malicious customer text** aimed at Jess, SUPPORT, IDM or an AI.

### Threats, defences and tests

| # | Threat | Defence | Tested by | From |
|---|---|---|---|---|
| T1 | Customer A reads, lists, infers or changes B's data | One query helper takes the tenant from the session; composite keys `(tenant_id, id)`; tenant-bound foreign keys; random ids; another tenant's id behaves exactly like a missing id (404) | Two fictional tenants attack each other through every helper operation, with ID guessing, injected identifiers and missing tenants | B1 |
| T2 | A query written without a tenant | `scoped()` refuses to exist without one; only the helper, the kill switch, the audit writer and the migrator may prepare SQL | Missing-tenant tests; a scan of `lib/` for `.prepare(` | B1 |
| T3 | Staff acting as owner, or a forged role | The role is read from the database on every request; never from a cookie or a link | Forged-cookie tests | B3 |
| T4 | CSRF from a sibling subdomain or another site | `__Host-` cookie, SameSite=Strict; exact Origin check plus an `x-portal: 1` header on every write; JSON only; 16 KB cap | Cross-origin, missing-header and wrong-type tests | B3/B5 |
| T5 | XSS | CSP with no inline script, no eval, Trusted Types with no policy; pages built from text, never `innerHTML`; customer text shown as text | Header tests on every response; no `<script`, inline style or event attribute in any page; nothing from the request repeated | B0 |
| T6 | Clickjacking | `frame-ancestors 'none'`, `X-Frame-Options: DENY` | Header tests | B0 |
| T7 | The portal reached at another address (pages.dev, preview, IP) | Exact host allowlist, https only; 421 before anything is read | Host tests (database never touched) | B0 |
| T8 | Paths nobody meant to serve (source, config, `.git`) | Exact route allowlist, no static files, one function | Unknown-path tests | B0 |
| T9 | Something goes wrong and the portal must close now | The D1 kill switch on every request, failing closed; the CNAME as backup | On, off, unreadable, hung, bad values, no caching | B0 |
| T10 | Guessing invite links or sessions | 256-bit random tokens; stored as hashes; rate limits per account and per hashed IP in D1 | Token and rate-limit tests | B3/B5 |
| T11 | Stolen login | Passkeys (phishing-resistant, nothing reusable to steal); revoke ends sessions at once | Revocation tests | B3 |
| T12 | Fake updates pushed to customers | Ed25519 signature over the whole request, which names its route and the portal's address; sequence numbers (older or equal refused, by the database too); nonces (once only) and a 5-minute window; the whole publish in one transaction; the portal holds only the public key (section 12) | Bad signature, replay, old and equal sequence, expired, wrong route and address, unknown tenant and field, tenant against tenant, rollback and race tests (`tests/publish*.test.mjs`, `tests/tray.test.mjs`) | B2a |
| T13 | Internal data leaking | It never reaches the portal: SUPPORT builds each customer's view through an allowlist; a canary in every internal field is searched for in every response, log and export | Canary sweep | B2b/B4 |
| T14 | Customer text attacking Jess or the tools | Untrusted: cleaned, capped, shown as text, never followed or sent to an AI, rescanned before any IDM handoff; nothing imports without Jess accepting it | Intake tests | B5 |
| T15 | Bad code going live | Public repo with `main` protected; Strict Dad on every PR; deploy only on Jess's merge (Cloudflare's Git integration, so no deploy token exists anywhere); previews off | Strict Dad; IDM's tripwire flags any direct push | B0/B0b |
| T16 | Stolen D1 dump | Holds customer-safe data only; no secrets, no private key, session and invite tokens stored as hashes | Schema review; secret-shaped column names absent | B1/B3 |
| T17 | Logs or the audit leaking personal data | The audit takes ids and fixed codes only and refuses anything else; errors never repeat what was typed | Audit refusal tests | B1 |
| T18 | Jess's PC compromised | Known gap, as in GOVERNANCE.md. The signing key is locked by Jess's passphrase (15 minutes at a time); the PC never listens publicly | Pinned-network guard test in SUPPORT | B2b |
| T19 | Denial of service or running past the free tier | Cloudflare's own protection; rate limits; the kill switch; small fixed responses | Rate-limit tests | B5 |
| T20 | Losing the portal's own data | Republishing from SUPPORT rebuilds every view; portal-only data (accounts, passkey public keys, tray items) is pulled into SUPPORT's encrypted backup on each Fetch; D1 has 7 days of point-in-time recovery | Restore drill before go-live | B7/B8 |
| T21 | The domain or the pages.dev name taken over | Delete the CNAME before deleting the project, never the other way round; HSTS on the exact name | Runbook | B7 |

No attachments in Phase B. Errors never repeat what was typed, and logs hold ids and codes only.

### What is out of scope, said plainly

- A compromised customer device can do whatever that customer can. Passkeys limit it to that device.
- Cloudflare itself is trusted as a processor. It is named in the privacy notice (B7).
- Timing differences between "another tenant's id" and "no such id" are not measured; ids are random 128-bit values, so guessing one is not practical anyway.

## 9. Privacy (UK GDPR basics, not legal advice)

- Jess is the controller; Cloudflare is a processor. Its data processing terms must cover UK transfers (to check before go-live).
- A plain-English privacy notice page, and an update to the services site's privacy page (B7).
- Retention (PB13): tray text 30 days after import; closed tickets leave the portal 12 months after closing; a removed person's account and passkeys go at once; a departed customer within 30 days; the portal audit 12 months (ids only).
- Erasing a customer in SUPPORT publishes a delete; the portal removes everything of theirs.
- Subject access and breach handling: runbooks in B7.

## 10. Public repo rules

- **Fictional data only.** Made-up businesses (Example Bakery Ltd, Demo Garage), `.example`, `.test` and `.invalid` domains, Ofcom's drama numbers for phones. `tests/fictional.test.mjs` checks every email and web address in the repo.
- **No real customer name, email, address or domain**, in code, tests, docs, issues, PRs or commit messages. The list of real names to watch for stays private (in this repo, the list itself would leak them).
- **No secrets.** No Cloudflare token, account ID or database ID. Bindings are set in the Cloudflare dashboard by Jess.

## 11. Increments and the go-live gate

| # | What | Where |
|---|---|---|
| B0 | This note; the skeleton: address allowlist, headers, kill switch, closed page, fake D1 for tests | portal |
| B0b | The Strict Dad caller | portal |
| B1 | Schema, migrations, the tenant-scoped query helper, the audit writer, the two-tenant attack suite | portal |
| B2a | Publish endpoint (signature, sequence, nonce, one transaction) and tray endpoints | portal |
| B2b | `customerProjection()`, Publish preview, the passphrase-locked key, the pinned network exception | SUPPORT |
| B3 | Invites, passkeys, sessions, revoking | both |
| B4 | Read-only pages | both |
| B5 | Open a ticket and reply; rate limits; the Portal inbox in SUPPORT | both |
| B6 | Versioned quotes and the owner's decision | both |
| B7 | Privacy notice, retention clean-up, erase, subject access, breach runbook, emergency-stop card | both |
| B8 | Go-live pack: privacy sweep, scripted drills, review checklist | both |

**Go-live gate** (all of these, then Jess's explicit yes): Phase A finished and used with real tickets for a few weeks; B0 to B8 merged and Strict Dad clean, plus a security review by a fresh reviewer against this threat model; the restore drill; the kill switch off and on in under 5 minutes from a phone; the privacy notice live; the first customer agreeing to try it, knowing email still works.

## 12. Publish and the tray (B2a)

SUPPORT reaches the portal through three endpoints, and only when Jess presses Publish or Fetch. The portal never calls SUPPORT. All three are `POST`, JSON and signed (`lib/support.mjs`):

| Path | Kind | Does |
|---|---|---|
| `/api/support/publish` | `publish` | Replaces one customer's whole view with a snapshot, or makes a new customer |
| `/api/support/tray` | `tray-fetch` | Hands SUPPORT the customer submissions it hasn't confirmed yet |
| `/api/support/tray/ack` | `tray-ack` | SUPPORT confirms it has these tray items |

### The signed request

- **The body** is one JSON object in UTF-8, sent as `Content-Type: application/json`. Its fields, all required and nothing else:

| Field | Value |
|---|---|
| `v` | `1` |
| `kind` | the route's kind (table above): a message for one route is refused on another |
| `portal` | the address it was signed for (`js-spec-support-portal-demo.pages.dev` or `support.jsspec.uk`): a demo message is refused at the live address and the other way round |
| `at` | when SUPPORT signed it, `YYYY-MM-DDTHH:MM:SS.mmmZ`, a real time (no 31 February, no 24:00) |
| `nonce` | 128 random bits, 32 lower-case hex characters, never used before |
| `tenant` | the customer's id, always: `tn_` and 32 lower-case hex characters (128 random bits). SUPPORT makes a new customer's id itself (decision B2a-3) |
| `create` | publish only: `true` makes the customer named by `tenant` (with `seq` 1); `false` publishes to one that exists |
| `seq` | publish only: this snapshot's sequence number, a whole number from 1 |
| `snapshot` | publish only: the customer's whole view (`lib/snapshot.mjs`) |
| `items` | tray-ack only: 1 to 200 tray ids, each once |

- **The signature** is Ed25519 over the body's exact bytes, in the header `x-support-signature` as base64url without padding (86 characters), in its one canonical spelling (the last character's spare bits zero; the same goes for the key). Nothing in the request but the body is trusted; the tenant, the route and the address are all inside what is signed.
- **The key.** The portal holds SUPPORT's **public** key only, in `lib/config.mjs` (`SUPPORT_PUBLIC_KEY`, the raw 32 bytes as base64url). It is code, so changing it is a pull request Jess merges, never a dashboard setting. B2a ships it as `null`: until B2b makes the key pair, every support endpoint answers 503 and changes nothing. The private half stays in SUPPORT, locked by Jess's passphrase (B2b).

### What the portal checks, in order

After the address and the kill switch (section 4), failing closed at the first doubt. Every answer is a fixed JSON code with the security headers; none repeats anything from the request.

1. SUPPORT's public key is configured and valid, else **503** `not-ready`.
2. No `Origin` header (a browser always sends one; SUPPORT never does), else **403** `not-allowed`. No CORS header is ever sent.
3. `Content-Type: application/json` (optionally `; charset=utf-8`), else **415** `wrong-type`.
4. The body is at most 512 KiB for a publish and 16 KiB for the tray routes, read with a cap whether or not a length is declared, else **413** `too-large`.
5. The signature matches the body, else **401** `bad-signature`.
   **Nothing is read from or written to the database before this point** (beyond the kill switch), so an unsigned request costs nothing and leaves no trace, not even an audit row.
6. The database is at this code's schema version (`schemaReady()`), else **503** `not-ready`.
7. The message is exactly right for its route and this portal (the field table above), else **400** `invalid`.
8. `at` is within 5 minutes of the portal's clock, either way, else **401** `expired`.
9. The route's own work. A publish is first checked by a read, in this order: the nonce is new (else **409** `replayed`, so the very same message sent twice always says so); for a create, the id isn't a tenant already (else **409** `exists`); otherwise the tenant exists (else **404** `not-found`) and the sequence is higher than the last (else **409** `old-sequence`). Then everything happens in one transaction, which checks all of that again (two requests can race), and that the snapshot fits the catalogue (else **400** `invalid`). The tray routes go straight to their transaction: the tenant exists (else **404** `not-found`), the nonce is new (else **409** `replayed`). Inside a transaction only a missing tenant (or, confirming, an item that isn't the tenant's) may answer `not-found`; any other refusal by the database, a foreign key included, is **400** `invalid`.

From step 7 on, a refusal is audited (ids and codes only): only SUPPORT could have signed it, so it is worth knowing about. It is audited once per message, not every time the same message is sent: `support_refusals` keeps the SHA-256 of each refused body, and a body seen there already writes no new audit row. Fingerprints are cleared with the nonces (15 minutes, by the next request that succeeds), so a captured message replayed again and again adds at most one audit row each time they are cleared. A database failure is **500** `failed`, and changes nothing.

### Publish: the whole view, in one transaction

A snapshot is one customer's whole view: the business (name, plan, response promise, this month's allowance) and every person, asset, ticket, timeline entry and quote, each with SUPPORT's own id for it. Exactly those keys at every level: an unknown key anywhere (a `tenant_id`, a priority, an internal note, a seventh table) refuses the whole snapshot, and so does any value the catalogue doesn't accept, an id of the wrong kind, an id, email or ticket reference used twice, or a timeline entry or quote pointing at a ticket that isn't in the same snapshot. At most 50 people, 200 assets, 500 tickets, 2,000 timeline entries and 200 quotes.

The publish is **one D1 batch** (all of it or none of it), built by the query helper (`publishSnapshot()` in `lib/tenancy.mjs`):

1. Record the nonce, tied to the tenant (`support_nonces`). The insert is also the guard: it gives the nonce its time only if the tenant exists, and the database refuses a nonce with no time, so a tenant that doesn't exist fails the batch (not-found). A nonce seen before fails it too (its primary key: replayed).
2. Set the tenant's details, sequence and `published_at`. The trigger `tenants_sequence_forward` fails the batch if the sequence isn't higher than the last one. The portal checks this first too, so an old sequence normally never reaches a write; the trigger is what makes two racing publishes safe.
3. Remove the timeline entries, quotes, assets and people the snapshot leaves out.
4. Park the unique values rows are giving up: a kept person's old email, a kept ticket's old reference, and the reference of each ticket the snapshot leaves out are set to a placeholder no snapshot can hold (it has a space in it). So an email or reference can move to another row, or two can swap, whatever order the snapshot lists its rows in.
5. Insert or update every row of the snapshot, parents first. A kept row is updated in place, never deleted and added again (B3's passkeys will hang off people), and a kept timeline entry or quote moves to its new ticket (or, a quote, to none).
6. Remove the tickets the snapshot leaves out. Last, so no kept quote still points at one (its foreign key would refuse it) and no kept timeline entry is deleted with one.
7. The audit entry (`publish`, `ok`), then clear nonces and refusal fingerprints older than 15 minutes.

Each table is one statement with the rows as one bound JSON value (`json_each`), so a publish is at most 17 statements whatever its size (a create, 10). Afterwards the five tables hold exactly the snapshot.

The tray is never part of a snapshot: customers fill it, and its items survive every publish.

**A new customer** is a publish with `create: true` and `seq: 1`, naming the new tenant's id, which SUPPORT made (`tn_` and 128 random bits in lower-case hex, the format of `lib/ids.mjs`). The first statement inserts the tenant; its primary key refuses an id that is already a tenant, so a create never writes over anyone. The answer is `{ "ok": true, "tenant": "tn_...", "seq": 1 }`. If that answer is lost and SUPPORT sends the create again (a fresh nonce, the same id), the portal answers **409** `exists` and changes nothing: SUPPORT then knows the customer is there and publishes to it as usual (`create: false`, `seq` 2), which brings it up to date whichever attempt landed. The same 409 answers a create for an id another customer already has, and their data is untouched. (The `exists` answer carries only the code, like every refusal; SUPPORT already knows the id it sent.)

### The tray: fetch and confirm

- **Fetch** hands over this tenant's items not yet confirmed, oldest first, at most 200, with `more: true` when there are others: `id`, `person_id`, `kind`, `ticket_id`, `quote_id`, `body`, `decision`, `submitted_at`. Nothing else: no other tenant, no `tenant_id`, no person's name or email, no audit. Its nonce, its audit entry and the read are one transaction, so a replayed fetch gets nothing.
- **Confirm** (`tray-ack`) sets `imported_at` on each listed item not yet confirmed (one already confirmed keeps its first time) and nothing else, and answers `confirmed`: how many items this request newly confirmed (0 when SUPPORT confirms the same items again). All or nothing: if any id isn't one of this tenant's tray items (another tenant's, made up, or removed meanwhile), **404** and nothing changes. That check is the nonce's guard, in the same transaction as the change, so nothing can slip between the check and the write. Confirmed items are not handed out again, and stay in the portal until retention removes them (30 days after import, B7).
- Tray text is untrusted (T14). SUPPORT treats it as text and imports nothing without Jess accepting it (B5).
- Text anywhere (a snapshot, or later a customer's) must be well-formed: a lone surrogate (half of a UTF-16 pair, which JSON can spell as `\ud800`) is refused, as is any date or time that isn't real.

### Getting 0002 into D1

Migration `0002_publish` adds `support_nonces`, `support_refusals`, the trigger and `tray.imported_at`. It reaches D1 the way 0001 did: Jess pastes it into the D1 console. Until then the support endpoints answer 503 `not-ready`; the pages are unaffected. For B2a, pasting it before or after the deploy are both safe.

**Once B5's pages write through the query helper, that changes:** the catalogue (`lib/tables.mjs`) includes `tray.imported_at`, so the helper names that column in every tray read and write, and those would fail on a database without 0002. From then on, any migration a deploy relies on must be pasted **before** that deploy goes live. (B5 should also make the pages check `schemaReady()`, as the support endpoints do.)

## 13. Decisions

Decisions B2a needed that this note didn't settle. Each took the most conservative option and is **proposed, for Jess**: none is final until Jess says so, and changing one is a small pull request. B2a-3 and B2a-12 were changed after an independent review of B2a, before it was merged.

| # | Decision | Proposed |
|---|---|---|
| B2a-1 | Wire format | The signature covers the body's exact bytes; the body names its route (`kind`) and the address it was signed for (`portal`), so one signed message can't be reused on another route or at the other address. **Proposed, for Jess.** |
| B2a-2 | Where the public key lives | In code (`lib/config.mjs`), changed only by a merged pull request; never an environment variable or dashboard setting. One key, no list: rotating it is a pull request. `null` until B2b, so the endpoints answer 503. The same key may serve the demo and live projects, because every message is bound to one address. **Proposed, for Jess.** |
| B2a-3 | Making a new customer | **Changed in the B2a review.** SUPPORT makes the new customer's id itself (`tn_` and 128 random bits in hex, checked by a strict pattern) and sends it in a publish with `create: true` and `seq: 1`. A create is never repeated into a second customer: sent again (a lost answer, a retry with a fresh nonce) or for an id that is already anyone's, it is **409** `exists`, writes nothing and never overwrites. SUPPORT then publishes to that id as usual. Chosen over "succeed again if the snapshot is identical" because it is simpler and has no case where a create touches an existing customer. Before the review the portal made the id, so a lost answer plus a retry left an orphan copy of people's details that SUPPORT, and so erase (B7), could never reach. **Proposed, for Jess.** |
| B2a-4 | Sequence numbers | Any number higher than the last is accepted (gaps are fine); equal or lower is refused, by the portal and again by the database. **Proposed, for Jess.** |
| B2a-5 | What a publish replaces | The five snapshot tables exactly (rows left out are removed; rows kept are updated in place, never deleted and re-added, even when a timeline entry or quote moves off a ticket the snapshot drops). The tray is never touched. **Proposed, for Jess.** |
| B2a-6 | Size limits | Publish body 512 KiB; tray bodies 16 KiB; per snapshot at most 50 people, 200 assets, 500 tickets, 2,000 timeline entries, 200 quotes. Each table is one statement (plus one to park emails and one to park references), so a publish is at most 17 statements in one batch. **Proposed, for Jess.** |
| B2a-7 | Nonces and time | Every signed request carries a nonce, kept 15 minutes; its time must be within 5 minutes either way (for clock drift). **Proposed, for Jess.** |
| B2a-8 | Origin | Any `Origin` header on a support endpoint is refused (403): only SUPPORT, never a browser, may call them. No CORS. **Proposed, for Jess.** |
| B2a-9 | The tray | Fetch returns only items not yet confirmed (200 at a time); confirming marks them (`imported_at`) rather than deleting them, matching "tray text 30 days after import" (section 9); deletion is retention's job (B7). Confirming is all or nothing, checked inside its transaction, and reports how many items it newly confirmed. **Proposed, for Jess.** |
| B2a-10 | What is audited | Signed requests only: every success, and every refusal from step 7 on, once per message (a replayed message adds no new row until its fingerprint is cleared, 15 minutes on). Unsigned or badly signed requests write nothing at all, so nobody on the internet can fill the database (T19). **Proposed, for Jess.** |
| B2a-11 | Later migrations | Pasted by hand in the D1 console, as 0001 (B1's recommendation); no endpoint runs `migrate()`. The support endpoints refuse (503) until the database matches the code. **Proposed, for Jess.** |
| B2a-12 | Emails and ticket references moving between rows | **Changed in the B2a review.** Any snapshot whose emails and references are unique is accepted, whatever order it lists its rows in: an email or reference may move from one row to another (kept, new or removed), two may swap, several may go round in a circle. The publish first parks the values rows are giving up on a placeholder no snapshot can hold, then writes the snapshot (section 12). Before the review this depended on the order of the rows, and a swap was refused. **Proposed, for Jess.** |
