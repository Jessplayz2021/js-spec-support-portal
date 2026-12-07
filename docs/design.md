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
- **The portal holds SUPPORT's public key only** (from B2a). Stealing everything in Cloudflare can't produce an update the portal would accept.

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
3. **The route allowlist.** Exact paths only; anything else is **404**. B0 serves `/` (a holding page) and `/app.css`, read-only: anything but GET and HEAD is **405**. Under `/api/` the 404 and 503 answers are JSON.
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
| T12 | Fake updates pushed to customers | Ed25519 signature over the whole snapshot; sequence numbers (older refused); nonces and a 5-minute window; the portal holds only the public key | Bad signature, replay, old sequence, wrong tenant tests | B2a |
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
