# Rules for agents (Loki, Claude, Codex) in js-spec-support-portal

This repo is the JS SPEC // SUPPORT portal, the customer side of Jess's support desk. **It is a public repo.** Everything in it, including every commit message, issue and PR, can be read by anyone. Read this before you open anything.

The backlog lives in [js-spec-idm](https://github.com/Jessplayz2021/js-spec-idm) (the portal is Phase B of #109). Follow js-spec-idm's `AGENTS.md` for labels, proposals and pull requests; the rules below come on top. The design and the threat model are in `docs/design.md`: a change that weakens a defence there needs Jess's explicit sign-off.

## Public means public

- **Made-up data only.** Use the fictional businesses (Example Bakery Ltd, Demo Garage), `.example`, `.test` and `.invalid` domains, and Ofcom's drama numbers (07700 900000 to 07700 900999) for phones. `tests/fictional.test.mjs` checks every email and web address.
- **Never write a real customer's name, email, address, domain or business**, anywhere: code, tests, docs, issues, PRs, commit messages, branch names. If you know one from another JS Spec repo, it stays there. The list of real names to watch for is private and never comes here.
- **No secrets, ever.** No Cloudflare token, account ID, database ID, API key, private key or passphrase. Bindings are set by Jess in the Cloudflare dashboard. If you think you need one, stop and ask Jess.
- **No internal details**: no private hostnames, IP addresses, file paths from Jess's PC, or links to private repos' contents.
- Local notes and commit messages go in `*.local.*` files, which are git-ignored.

## What the portal may never do (and neither may you, through it)

- **No outbound network.** The portal never calls SUPPORT, the PC, IDM, the hub, an AI or anything else. No `fetch(` in `lib/` or `functions/`.
- **No email.** No sending, no mail service, no keys for one (B9 would need its own approval).
- **Nothing internal.** The portal holds customer-safe data only (`docs/design.md` section 6). Never add a column for internal notes, triage, internal priority, email subjects, Gmail links, IDM numbers, passwords, payment details, or a token stored in the clear.
- **No Cloudflare actions.** Agents never get Cloudflare access. Deploys happen only when Jess merges to `main`.

## Code rules

- Plain JavaScript using Web APIs only (Request, Response, URL, Headers, `crypto.subtle`), so it runs in Cloudflare and under Node. No npm dependencies, no build step.
- **One way in.** `functions/[[path]].js` is the only file in `functions/`; it hands everything to `lib/app.mjs`. Keep `public/` free of static files (`_routes.json` and `_headers` only).
- **The order of checks never changes:** the address, then the kill switch, then the route. Nothing is read before the kill switch and nothing at all when it is closed or unreadable. The kill switch fails closed: never add a default, a cache or a fallback that opens it.
- **Exact routes only.** A new path is added to the route table on purpose, with its methods. No prefixes, no wildcards.
- **Every response goes through `secure()`** in `lib/headers.mjs`. Never weaken the CSP (no `unsafe-inline`, no `unsafe-eval`, no other origins); keep `public/_headers` identical (a test checks).
- **Pages are built from escaped text.** No inline scripts or styles, no event attributes, never `innerHTML`, and never repeat anything from the request.
- **Every database query goes through the tenant-scoped helper** (`lib/tenancy.mjs`, from B1). Only the helper, the kill switch, the audit writer and the migrator may call `.prepare(`. Never build SQL from anything the request said.
- **The audit is ids and codes only.** The writer refuses anything else; keep it that way.
- Migrations are numbered, forward-only and never edited once merged. Add a new one instead.
- Tests: `node:test`, no network (`tests/nonet.mjs`), the fake D1 (`tests/fake-d1.mjs`). Run `node --test tests/` before you open a PR. Every PR passes Strict Dad and is merged by Jess in IDM.
