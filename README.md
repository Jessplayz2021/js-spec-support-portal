# JS SPEC // SUPPORT portal

> Where JS Spec SERVICES customers will see their tickets, their Care plan and their quotes. **DEMO only, made-up data.**

The portal is the customer side of JS SPEC // SUPPORT. A customer signs in at **support.jsspec.uk** and sees how each of their tickets is going, how much of this month's Care allowance is used, their sites and renewals, and any quote waiting for them. They can open a ticket, reply, and accept or decline a quote. Email keeps working for anyone who'd rather use it.

SUPPORT itself stays private, on Jess's PC, and in charge. The portal only shows what Jess publishes, and anything a customer sends waits in a tray until Jess has looked at it. The PC never accepts a connection from the internet.

## Status: DEMO only

This is **version 0.2**: the design note and threat model, and the skeleton every later page sits on: the address check, the route allowlist, strict security headers, the kill switch and the closed page (B0); and the database: the schema and its migration, the tenant-scoped query helper every query goes through, the audit writer, and the two-tenant attack suite (B1). There is no sign-in yet, no publishing and no customer data of any kind.

- **Made-up data only.** Every page carries a DEMO banner. The demo runs on its own Cloudflare project with its own database, filled with fictional businesses (Example Bakery Ltd, Demo Garage).
- **No real customer is invited** until the go-live gate in [docs/design.md](docs/design.md) is met and Jess says yes.
- The plan is [js-spec-idm#109](https://github.com/Jessplayz2021/js-spec-idm/issues/109) (Phase B). The rest arrives one small PR at a time.

JS SPEC // SUPPORT portal is part of **JS Spec**, a family of small apps by [Jessplayz2021](https://github.com/Jessplayz2021).

## What it will never do

- **Never reach Jess's PC.** The portal makes no outbound calls at all. SUPPORT pushes and pulls; the portal only answers.
- **Never hold anything internal.** No notes, triage, internal priority, email subjects, Gmail links or IDM numbers are ever sent to it.
- **Never show one customer another's data.** Every query is scoped to one customer by a single helper, and two fictional customers attack each other in the tests.
- **Never send email.** Invites and updates are copied into Gmail by Jess.
- **Never hold a password or payment details.** There are no fields for them.

## How it's built

Cloudflare Pages with one Pages Function and a D1 database, on the free tier. Plain JavaScript using Web APIs only (Request, Response, URL, Web Crypto), so the same code runs in Cloudflare and under Node's test runner. No npm dependencies, no build step.

| Path | What |
|---|---|
| `functions/[[path]].js` | The only way in: every request goes to `lib/app.mjs` |
| `lib/app.mjs` | The address check, the kill switch, the route allowlist |
| `lib/killswitch.mjs` | Reads the kill switch from D1 on every request; fails closed |
| `lib/headers.mjs` | The security headers, on every response |
| `lib/pages.mjs`, `lib/assets.mjs` | The pages (built from escaped text) and the stylesheet |
| `lib/config.mjs` | The allowed addresses, the DEMO flag, the D1 binding name |
| `lib/tenancy.mjs` | The tenant-scoped query helper: every query about customer data |
| `lib/tables.mjs`, `lib/ids.mjs` | The catalogue of tables and columns the helper may use; random ids |
| `lib/audit.mjs` | The audit writer: ids and codes only |
| `migrations/`, `lib/migrations.mjs` | The schema, numbered and forward-only, and `migrate()` |
| `public/_routes.json`, `public/_headers` | Send everything to the function; the same headers for anything Cloudflare serves itself |
| `docs/design.md` | The design note and the full threat model |

Every request, in order: **the address** (https and `support.jsspec.uk` or the demo's `pages.dev` name only, else 421 and nothing is read), **the kill switch** (closed or unreadable: 503 and the closed page), **the route** (exact paths only, else 404; read-only, else 405). Every response, errors included, gets the security headers: a CSP with nothing inline and no framing, HSTS, no referrer, no sniffing, never cached, never indexed.

## The database

One D1 database per Pages project. The schema is `migrations/0001_init.sql` (the same text is in `lib/migrations.mjs`, because a Pages Function can't read files; a test keeps them identical).

| Table | Holds |
|---|---|
| `tenants` | One row per customer business: name, plan tier, published response promise, this month's allowance |
| `people` | Who at a customer may sign in (from B3): name, email, owner or staff |
| `assets` | Sites, domains and other things with renewals |
| `tickets`, `ticket_events` | The customer-safe title, status and timeline of each ticket |
| `quotes` | Each quote version sent: scope, exclusions, price, valid until, state, a hash of it |
| `tray` | What customers sent (a new ticket, a reply, a quote decision), waiting for you to fetch it |
| `audit` | Ids and codes only; append-only; never shown to customers |
| `switches` | The kill switch |
| `schema_migrations` | Which migrations have run |

- **Customers are kept apart by the keys themselves.** Every customer table's key is `(tenant_id, id)`, and a timeline entry or quote points at its ticket with `tenant_id` in the link, so not even raw SQL can attach one customer's row to another's. Ids are 128-bit random values with a prefix per table.
- **Every query goes through one helper.** `scoped(db, tenantId)` refuses to exist without a real tenant id. It writes every statement itself from a fixed list of tables and columns, always binds the tenant, offers no raw SQL, and refuses `tenant_id` in anything it is given. Another customer's id behaves exactly like an id that doesn't exist. A test fails if any other file but the kill switch, the audit writer and the migrator touches the database.
- **The audit takes ids and codes only.** Anything else (a name, an email, a sentence) is refused, and nothing is written.
- **Migrations are forward-only.** Each runs in one transaction and ends by recording itself, so pasting a file into the D1 console by hand and running `migrate()` give the same database. A database newer than the code is refused.
- **Nothing is wired to a page yet.** B2a adds the publish endpoint that fills these tables; B3 adds sign-in.

## The emergency stop

From any browser, with only your Cloudflare login. In the Cloudflare dashboard: **Workers & Pages, D1**, the portal's database, **Console**, then run:

```sql
UPDATE switches SET portal_off = 1;
```

Every page then says "The portal is closed for now. Please email us as usual.", from the very next request, with no deploy. To open it again, the same with `0`. If the switch can't be read for any reason (no database, no table, an error, no answer within 2 seconds, any value but 0), the portal stays closed.

**Backup stop:** delete the `support` CNAME at your DNS provider. The portal refuses every other address, so nothing stays reachable.

The `switches` table comes with the first migration and starts **closed** (`portal_off = 1`). Until it exists the portal shows the closed page, which is the safe way round.

## Tests

```text
node --test tests/
```

`node:test`, no npm packages, no network. Tests call the portal directly with a `Request` (no server, no socket) against a fake D1 (`tests/fake-d1.mjs`: Node's built-in in-memory SQLite behind D1's API). `tests/nonet.mjs` replaces every way out of the process (`fetch`, `WebSocket`, `EventSource`, the `http`, `https`, `http2`, `net`, `tls`, `dgram` and `dns` clients) with a stub that throws, and each file's last test fails if anything tried.

They cover: the security headers on every kind of response (pages, the stylesheet, HEAD, 404, 405, 421, 500, closed, unreadable), with a CSP that has nothing unsafe, and `public/_headers` identical to the code's list; every unknown path 404 (source files, `.git`, `index.html`, case and slash variants, encoded tricks) and `/api/` 404 as JSON; anything but GET and HEAD 405; other addresses, previews, ports, IPs and plain http 421 with the database never read; the kill switch open on exactly 0 and closed on 1, on no database, no table, no row, a failing read, a read that never answers (2-second timeout), null, strings and other numbers, read on every request with no caching, and the only thing a request reads; the DEMO banner on every page; no script, inline style, event attribute or anything from the request in any page; `node --check` on every file; and every email and web address in the repo made up or public.

For the database (B1): the migration matching its `.sql` file, applied in one transaction (a failure half-way leaves nothing), recording itself so a hand paste equals `migrate()`, run twice changing nothing, and a newer database refused; the kill switch row starting closed; the catalogue and the schema listing exactly the same columns; every customer table keyed `(tenant_id, id)`; no column that could hold a secret; raw SQL unable to tie one customer's timeline or quote to another's ticket; the audit append-only and kept when a customer is removed; values checked against the catalogue with refusals that never repeat the value; and the **two-tenant attack suite** (`tests/tenancy-attack.test.mjs`), run both ways round: Example Bakery Ltd and Demo Garage each listing and counting only their own rows in every table, guessing the other's ids (get, list, count, update, remove: exactly what a made-up id gets), unable to change or remove anything of the other's (byte for byte), unable to link a timeline entry, quote or tray item to the other's ticket, quote or person (the same refusal as a made-up id), and reusing the other's ids, references and emails getting separate rows that reveal nothing; `tenant_id` refused wherever it is passed; injected table, column and order names refused and values always bound; 28 kinds of missing or malformed tenant refused before a single statement is prepared; a tenant that doesn't exist seeing nothing; and every statement the helper sends bound to its own tenant as `?1`.

Node 22.13 or newer (for `node:sqlite` in the tests; the portal itself doesn't use it). There is no `npm test` script, `engines` field or `.gitattributes` yet: each changes what Strict Dad checks, so they arrive with B0b under Jess's override.

## Setting it up (Jess's manual steps)

Agents never get Cloudflare access and no deploy token exists anywhere: Cloudflare builds `main` itself when you merge.

1. **GitHub:** create the public repo `Jessplayz2021/js-spec-support-portal`, push this branch, and protect `main` (pull requests only, Strict Dad required once B0b is in).
2. **Cloudflare account** with a passkey on it, yours only.
3. **D1:** create a database named `js-spec-support-portal-demo`.
4. **Pages project `js-spec-support-portal-demo`:** connect it to the repo with Cloudflare's Git integration. Production branch `main`; framework preset none; **no build command**; build output directory **`public`**; root directory the repo root. Turn **preview deployments off**. Under Settings, Bindings, add the D1 database as **`DB`**. Use today's compatibility date.
5. **Check it:** `https://js-spec-support-portal-demo.pages.dev/` should show the DEMO banner and "The portal is closed for now" (there is no `switches` table yet). That is correct.
6. **Create the demo's tables (once B1 is merged):** in the D1 console of the demo database, paste the whole of `migrations/0001_init.sql` and run it. The portal still shows the closed page (the switch starts closed). To open the demo: `UPDATE switches SET portal_off = 0;`. There's nothing to see behind it yet but the holding page.
7. **The real address (can wait until go-live):** a second Pages project with its own D1 for `support.jsspec.uk`; add the custom domain in Cloudflare first, then at your DNS provider a `CNAME`, host `support`, value `<that project>.pages.dev`, TTL 300. Until its database says otherwise, it shows the closed page. If you ever retire it, delete the CNAME **before** the project.

There is no `wrangler.toml`: every setting above lives in the Cloudflare dashboard, so this public repo holds no account or database IDs.

## Next steps

- **B0b, the Strict Dad caller** (`.github/workflows/strict-dad.yml`): not in this PR. It is added once the repo exists on GitHub, for Jess to sign off in IDM, the same way as SUPPORT's. The same PR should add the `npm test` script, `engines: node >=22.13.0` and a `.gitattributes` (`* text=auto eol=lf`), since each changes Strict Dad's own checks and needs Jess's override.
- **B2a:** the publish endpoint and the tray endpoints, which fill and read the B1 tables through the helper; and deciding how later migrations reach D1 (by hand in the console, as for 0001, or `migrate()` run by a signed publish). Then B2b in SUPPORT, B3 (passkeys), B4 to B8 ([docs/design.md](docs/design.md), section 11).

## Licence

MIT. See `LICENSE`.
