# JS SPEC // SUPPORT portal

> Where JS Spec SERVICES customers will see their tickets, their Care plan and their quotes. **DEMO only, made-up data.**

The portal is the customer side of JS SPEC // SUPPORT. A customer signs in at **support.jsspec.uk** and sees how each of their tickets is going, how much of this month's Care allowance is used, their sites and renewals, and any quote waiting for them. They can open a ticket, reply, and accept or decline a quote. Email keeps working for anyone who'd rather use it.

SUPPORT itself stays private, on Jess's PC, and in charge. The portal only shows what Jess publishes, and anything a customer sends waits in a tray until Jess has looked at it. The PC never accepts a connection from the internet.

## Status: DEMO only

This is **version 0.3**: the design note and threat model, and the skeleton every later page sits on: the address check, the route allowlist, strict security headers, the kill switch and the closed page (B0); the database: the schema and its migrations, the tenant-scoped query helper every query goes through, the audit writer, and the two-tenant attack suite (B1); and SUPPORT's signed endpoints: publish, tray fetch and tray confirm (B2a). There is no sign-in yet and no page shows customer data. The endpoints are **off** as shipped: they need SUPPORT's public key, which arrives with B2b.

- **Made-up data only.** Every page carries a DEMO banner. The demo runs on its own Cloudflare project with its own database, filled with fictional businesses (Example Bakery Ltd, Demo Garage).
- **No real customer is invited** until the go-live gate in [docs/design.md](docs/design.md) is met and Jess says yes.
- The plan is [js-spec-idm#109](https://github.com/Jessplayz2021/js-spec-idm/issues/109) (Phase B). The rest arrives one small PR at a time.

JS SPEC // SUPPORT portal is part of **JS Spec**, a family of small apps by [Jessplayz2021](https://github.com/Jessplayz2021).

## Try the fictional customer preview

The demo project’s open home page shows Example Bakery Ltd on 18 June 2026. **Nothing is live.** Select All, Open or Resolved, then expand a request for its UK timeline. The wedding cake gallery includes a sample quote you can read. Plan & services shows the Care time left, first reply window and a domain renewal. Help explains what to email. Tab moves between controls, arrow keys change the filter and Space opens a request. Browsers without CSS `:has()` show all requests.

For an offline copy, run this from the repository root with a supported Node version in a fresh checkout. Open `preview.local.html` beside `preview.local.css`. The command uses the app’s demo responses and fake database with network calls disabled. Both files stay out of Git.

```sh
node --input-type=module -e "import {writeFileSync} from 'node:fs'; import {call} from './tests/helpers.mjs'; const page = await call('/'); const css = await call('/app.css'); writeFileSync('preview.local.css', css.body); writeFileSync('preview.local.html', page.body.replace('/app.css', 'preview.local.css'));"
```

Only the exact demo address with DEMO enabled and the kill switch open gets the preview. The real address still shows the holding page when open. The sample uses `checkSnapshot()` on fixed fictional records. It never reads customer tables or accepts submissions. No accounts, live tickets, quotes for approval or publishing access are enabled. Those still need the later increments and release review.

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
| `lib/demo.mjs`, `lib/demo-style.mjs` | Fictional dashboard for design review on the demo address |
| `lib/config.mjs` | The allowed addresses, the DEMO flag, the D1 binding name |
| `lib/tenancy.mjs` | The tenant-scoped query helper: every query about customer data |
| `lib/tables.mjs`, `lib/ids.mjs` | The catalogue of tables and columns the helper may use; random ids |
| `lib/audit.mjs` | The audit writer: ids and codes only |
| `lib/support.mjs` | SUPPORT's three signed endpoints: every check, in order (B2a) |
| `lib/signing.mjs` | Checking SUPPORT's Ed25519 signatures with its public key (Web Crypto) |
| `lib/snapshot.mjs` | Checking a published snapshot: exact fields, the catalogue, ids, links |
| `migrations/`, `lib/migrations.mjs` | The schema, numbered and forward-only, and `migrate()` |
| `public/_routes.json`, `public/_headers` | Send everything to the function; the same headers for anything Cloudflare serves itself |
| `docs/design.md` | The design note and the full threat model |

Every request, in order: **the address** (https and `support.jsspec.uk` or the demo's `pages.dev` name only, else 421 and nothing is read), **the kill switch** (closed or unreadable: 503 and the closed page), **the route** (exact paths only, else 404; the pages read-only and SUPPORT's endpoints POST only, else 405). Every response, errors included, gets the security headers: a CSP with nothing inline and no framing, HSTS, no referrer, no sniffing, never cached, never indexed.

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
| `support_nonces` | Each signed request's nonce, for 15 minutes, so none is accepted twice (B2a) |
| `support_refusals` | A fingerprint of each refused signed request, for 15 minutes, so a replayed one is audited once, not every time (B2a) |

- **Customers are kept apart by the keys themselves.** Every customer table's key is `(tenant_id, id)`, and a timeline entry or quote points at its ticket with `tenant_id` in the link, so not even raw SQL can attach one customer's row to another's. Ids are 128-bit random values with a prefix per table.
- **Every query goes through one helper.** `scoped(db, tenantId)` refuses to exist without a real tenant id. It writes every statement itself from a fixed list of tables and columns, always binds the tenant, offers no raw SQL, and refuses `tenant_id` in anything it is given. Another customer's id behaves exactly like an id that doesn't exist. A test fails if any other file but the kill switch, the audit writer and the migrator touches the database.
- **The audit takes ids and codes only.** Anything else (a name, an email, a sentence) is refused, and nothing is written.
- **Migrations are forward-only.** Each runs in one transaction and ends by recording itself, so pasting a file into the D1 console by hand and running `migrate()` give the same database. A database newer than the code is refused.
- **SUPPORT fills them, nothing else.** The publish endpoint (B2a) writes a customer's whole view in one transaction; no page reads them yet (B4). B3 adds sign-in.

## Publishing and the tray (B2a)

SUPPORT, on your PC, calls three endpoints when you press Publish or Fetch; the portal never calls SUPPORT. Full detail in [docs/design.md](docs/design.md), section 12.

| Endpoint | Does |
|---|---|
| `POST /api/support/publish` | Replaces one customer's whole view (business, people, assets, tickets, timeline, quotes) with a snapshot, or makes a new customer |
| `POST /api/support/tray` | Hands SUPPORT the submissions it hasn't confirmed yet: what the customer sent, nothing else |
| `POST /api/support/tray/ack` | SUPPORT confirms it has them; they aren't handed out again |

- **Signed by SUPPORT.** Each request is JSON, signed with Ed25519 over its exact bytes. The portal holds only SUPPORT's **public** key (`lib/config.mjs`), so nothing stolen from Cloudflare can make a request it accepts. Until B2b sets that key, the endpoints answer 503 and change nothing.
- **Once, in time, for one portal.** Each request names its route and the address it was signed for, carries a fresh nonce (refused if seen before) and its time (refused if more than 5 minutes out). A publish carries a sequence number: equal or older is refused, by the portal and again by the database itself.
- **All or nothing.** A publish, its nonce and its audit entry are one database transaction. A failure anywhere leaves nothing behind; of two publishes racing with the same sequence, exactly one wins. Rows may move between tickets, and emails and ticket references between rows, in any order.
- **New customers.** SUPPORT makes each new customer's id and sends it with `create: true`. Sending it again (say the answer was lost) is refused as `exists` and never writes over anything, so there is never a second copy.
- **Fails closed.** No key, a browser (any `Origin`), not JSON, too big (512 KiB for a publish, 16 KiB for the tray), a bad signature, an unknown field anywhere, an unknown customer, the kill switch on or unreadable, a database without migration 0002: each is refused with a fixed JSON code that repeats nothing. Unsigned requests read nothing past the kill switch and leave no trace; signed ones are audited (ids and codes only), a refused one once however often it is sent again.
- **Decisions to confirm.** Twelve choices B2a had to make (wire format, where the key lives, limits, the tray, what is audited) are listed in design.md section 13, each **proposed, for Jess**.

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
npm test
```

`node:test`, no npm packages, no network. Tests call the portal directly with a `Request` (no server, no socket) against a fake D1 (`tests/fake-d1.mjs`: Node's built-in in-memory SQLite behind D1's API). `tests/nonet.mjs` replaces every way out of the process (`fetch`, `WebSocket`, `EventSource`, the `http`, `https`, `http2`, `net`, `tls`, `dgram` and `dns` clients) with a stub that throws, and each file's last test fails if anything tried.

They cover: the security headers on every kind of response (pages, the stylesheet, HEAD, 404, 405, 421, 500, closed, unreadable), with a CSP that has nothing unsafe, and `public/_headers` identical to the code's list; every unknown path 404 (source files, `.git`, `index.html`, case and slash variants, encoded tricks) and `/api/` 404 as JSON; anything but GET and HEAD 405; other addresses, previews, ports, IPs and plain http 421 with the database never read; the kill switch open on exactly 0 and closed on 1, on no database, no table, no row, a failing read, a read that never answers (2-second timeout), null, strings and other numbers, read on every request with no caching, and the only thing a request reads; the DEMO banner on every page; no script, inline style, event attribute or anything from the request in any page; `node --check` on every file; and every email and web address in the repo made up or public.

For the database (B1): the migration matching its `.sql` file, applied in one transaction (a failure half-way leaves nothing), recording itself so a hand paste equals `migrate()`, run twice changing nothing, and a newer database refused; the kill switch row starting closed; the catalogue and the schema listing exactly the same columns; every customer table keyed `(tenant_id, id)`; no column that could hold a secret; raw SQL unable to tie one customer's timeline or quote to another's ticket; the audit append-only and kept when a customer is removed; values checked against the catalogue with refusals that never repeat the value; and the **two-tenant attack suite** (`tests/tenancy-attack.test.mjs`), run both ways round: Example Bakery Ltd and Demo Garage each listing and counting only their own rows in every table, guessing the other's ids (get, list, count, update, remove: exactly what a made-up id gets), unable to change or remove anything of the other's (byte for byte), unable to link a timeline entry, quote or tray item to the other's ticket, quote or person (the same refusal as a made-up id), and reusing the other's ids, references and emails getting separate rows that reveal nothing; `tenant_id` refused wherever it is passed; injected table, column and order names refused and values always bound; 28 kinds of missing or malformed tenant refused before a single statement is prepared; a tenant that doesn't exist seeing nothing; and every statement the helper sends bound to its own tenant as `?1`.

For publishing and the tray (B2a), with a key pair made in memory for each run (no key is in the repo): a publish replacing the whole view and leaving the tray alone, updating kept rows in place, making a new customer (sequence 1 only); POST only; as shipped (no key) every endpoint 503 with nothing read, the Pages entry point never handing over a test key; a missing, malformed or wrong signature (another key, another message, one byte changed) 401 with nothing read past the kill switch and no audit row; anything but JSON 415; too big 413, with or without a declared length; any `Origin` 403; 30 kinds of malformed message (extra and missing fields, wrong version, kind, address, time, nonce, tenant or sequence, not JSON, not UTF-8) 400 and audited; 30 kinds of bad snapshot (a seventh table, `tenant_id`, a priority, an internal note, a password, bad values, wrong or repeated ids, repeated emails or references, links outside the snapshot or to the other customer's ticket, too many rows) 400 with nothing changed; more than 5 minutes either way 401; an unknown customer 404 on every route; an older or equal sequence 409 before any write is tried, and refused by the database trigger on its own too; a nonce reused on any route 409; nonces cleared after 15 minutes and never sooner; the kill switch on or unreadable 503 with nothing else read; a database without 0002 503; every answer fixed JSON with the security headers, repeating nothing. Under attack (`tests/publish-attack.test.mjs`), both ways round: a publish reusing all of the other customer's ids, references and emails leaving the other byte for byte the same; no link to the other's ticket; a signed message unable to be turned on the other customer or the live address; a failure at each of 8 points (and while making a new customer) leaving nothing at all, not even the nonce; two (and five) publishes racing with one sequence, and three requests racing with one nonce, exactly one winning, decided by the database. The tray (`tests/tray.test.mjs`): only that customer's unconfirmed items, with exactly the allowed fields and nothing of the other customer, people or the audit; a fetch changing nothing else; confirmed items not handed out again and kept; confirming the other customer's (or a made-up) item 404 with nothing confirmed; bad lists refused; 200 at a time with `more`; a replayed fetch getting nothing. From the B2a review (`tests/publish-moves.test.mjs` and additions to the files above): a quote or timeline entry kept while its ticket goes (moved, or left with no ticket) ending exactly as the snapshot says and never deleted and added again; emails and ticket references moving between rows, swapping and going round in a circle, listed in either order; a database refusal never saying not-found while the customer is there; a create sent again, or for another customer's id, 409 `exists` with nothing written; a captured message replayed 10 times audited once; a signature or key spelt with its spare bits changed refused; lone surrogates and impossible dates (31 February, 24:00) refused; a confirmation's all-or-nothing check inside its transaction, and `confirmed` counting only what changed.

Node 22.20 or newer in the 22 line, or 24.7 or newer (`engines` in `package.json`). Only the tests need it: older versions of `node:sqlite` refuse the numbered parameters (`?1`) the queries use; the portal itself doesn't use `node:sqlite`. `npm test` runs `node --test "tests/*.test.mjs"`, and Strict Dad runs it on every pull request.

## Setting it up (Jess's manual steps)

Agents never get Cloudflare access and no deploy token exists anywhere: Cloudflare builds `main` itself when you merge.

1. **GitHub:** create the public repo `Jessplayz2021/js-spec-support-portal`, push this branch, and protect `main` (pull requests only, Strict Dad required once B0b is in).
2. **Cloudflare account** with a passkey on it, yours only.
3. **D1:** create a database named `js-spec-support-portal-demo`.
4. **Pages project `js-spec-support-portal-demo`:** connect it to the repo with Cloudflare's Git integration. Production branch `main`; framework preset none; **no build command**; build output directory **`public`**; root directory the repo root. Turn **preview deployments off**. Under Settings, Bindings, add the D1 database as **`DB`**. Use today's compatibility date.
5. **Check it:** `https://js-spec-support-portal-demo.pages.dev/` should show the DEMO banner and "The portal is closed for now" (there is no `switches` table yet). That is correct.
6. **Create the demo's tables (once B1 is merged):** in the D1 console of the demo database, paste the whole of `migrations/0001_init.sql` and run it. The portal still shows the closed page (the switch starts closed). To open the demo: `UPDATE switches SET portal_off = 0;`. The demo address then shows the fictional customer preview.
   **Then, once B2a is merged:** paste the whole of `migrations/0002_publish.sql` the same way. Until you do, SUPPORT's endpoints answer "not ready"; the pages are unaffected. (They stay off anyway until B2b puts SUPPORT's public key in `lib/config.mjs`.)
7. **The real address (can wait until go-live):** a second Pages project with its own D1 for `support.jsspec.uk`; add the custom domain in Cloudflare first, then at your DNS provider a `CNAME`, host `support`, value `<that project>.pages.dev`, TTL 300. Until its database says otherwise, it shows the closed page. If you ever retire it, delete the CNAME **before** the project.

There is no `wrangler.toml`: every setting above lives in the Cloudflare dashboard, so this public repo holds no account or database IDs.

## Next steps

- **B0b is in:** the Strict Dad caller (`.github/workflows/strict-dad.yml`), the `npm test` script it runs, `engines` and `.gitattributes`. A later change to the caller, the test script or `.gitattributes` changes Strict Dad's own checks, so it needs Jess's override in IDM.
- **B2b, in SUPPORT:** `customerProjection()`, the Publish preview, the passphrase-locked key, and a small portal PR that puts SUPPORT's public key in `lib/config.mjs`. Then B3 (passkeys), B4 to B8 ([docs/design.md](docs/design.md), section 11).
- **Confirm the B2a decisions** in [docs/design.md](docs/design.md), section 13 (each marked proposed, for Jess).

## Licence

MIT. See `LICENSE`.
