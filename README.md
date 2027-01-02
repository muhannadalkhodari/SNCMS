# SNCMS — SyBots National Challenge Management System

Development foundation for a competition management system. This repository contains source code and synthetic fixtures only. It is not a live service or ready for real participant data.

## Local development

Node 24 LTS and npm are required.

```sh
npm ci
npm run typecheck
npm test
npm run build
npm run dev:api   # loopback-only on port 8787
npm run dev:web   # separate terminal
```

The React/Vite UI proxies the portable Hono API locally; the Worker runtime is tested using Miniflare. Do not deploy before security and acceptance testing. No operational records, credentials, private documents, production binding IDs, or network configuration belong in this repository.

## Copyright

No open-source license is granted by this repository.

## Database foundation

`src/core/db` defines the shared parameterized statement and atomic batch contract, versioned forward migrations with SHA-256 ledger, and a disposable-test-only rollback. The Node adapter enables foreign keys and transactions; the D1 adapter uses prepared statements and D1 atomic batches. The first migration establishes season, category, rule version, current rule and authority epochs. Further entities are added in their respective feature migrations.

Migrations must run under exclusive maintenance before service start; never invoke them from an HTTP request. Do not roll back a real database by dropping tables. Tests use SQLite in memory and isolated local D1, never a cloud database.

## Authentication foundation
The optional auth API provides login, me and logout with password verifiers (PBKDF2-HMAC-SHA-256, per-account random salt), opaque hash-only sessions, expiry and revocation, exact Origin checks, HttpOnly/SameSite cookies, and per-login throttling. No default accounts or credentials. Role grants follow separately; login alone confers no administrative access. For a disposable local environment, set SNCMS_DB_PATH and SNCMS_AUTH_ORIGIN (loopback origin only for non-TLS dev). An authorized maintenance operator may run `node src/local/provision-user.ts` with SNCMS_DB_PATH and SNCMS_LOGIN configured, providing the password via protected stdin, not command arguments or Git. Worker authentication is disabled unless both the provisioned DB binding and HTTPS AUTH_ORIGIN are present. Run migrations out-of-band before serving Worker requests. Production CPU/rate limits, global abuse controls, LAN TLS, backup/recovery and security acceptance still require validation; do not deploy this checkpoint.

## RTL interface and browser test

The field route (/judge or /desk) uses a phone-first layout; /admin has a responsive desktop workspace. Both use locally bundled Arabic/Latin fonts rather than network fonts. Authentication and the owned-task read model are live in configured development mode; feature cards are explicitly unavailable placeholders. `npm run test:ui` tests real Chromium against a disposable Node/SQLite service and Vite, at 360/390/430/768/1440px on both routes with touch targets at least 48px; it also exercises login, scoped tasks and logout. This browser test uses a local isolated development origin and does not publish the system.

## Synthetic registration demo

The registration workflow is intentionally isolated from real Forms, Sheets and participant data. A local disposable demo can be started with `SNCMS_SYNTHETIC_DEMO=1`, `SNCMS_AUTH_ORIGIN=http://127.0.0.1:5173` and a protected `SNCMS_DEMO_PASSWORD` of at least 12 characters; do not set a persistent DB path. Start `npm run dev:api` and `npm run dev:web` as usual. The synthetic registrar login is `demo.registrar`, with the password you supply. Demo season and epoch IDs are displayed in the test fixtures (`demo-season`, `demo-epoch`). The source headers are synthetic and intentionally do not match the live source. Registration services are absent from the ordinary Worker runtime and production configuration; no connector tokens, real data, or documents are included.
Both copied snapshot imports use a full preview, keyed identity, encrypted private payload, explicit staging, and checkpointed row-atomic batches; failures remain traceable. The end-to-end synthetic test exercises payment/contact, both forms, scoped eligibility, signed-consent evidence, roster lock and an allowlisted profile candidate, not publication. Actual file storage, operator authorization/TLS and cloud invocation limits require later operational acceptance.

## Adopted product UX rebuild (synthetic checkpoint)

See [product route and acceptance contract](docs/product-rebuild.md). For the new local synthetic product (24 fictional teams, 48 planned matches, two fields), use:
```sh
export SNCMS_SYNTHETIC_DEMO=1 SNCMS_PRODUCT_DEMO=1 SNCMS_AUTH_ORIGIN=http://127.0.0.1:5173
# Supply a strong disposable SNCMS_DEMO_PASSWORD via environment; do not commit it.
npm run dev:api
# In a separate terminal: npm run dev:web
```
Accounts: demo.manager, demo.registrar, demo.judge, demo.judgeb, demo.chief, demo.reception, demo.inspector, demo.research, demo.social. The public routes /display/arena?hall=1, /display/arena?hall=2 and /display/schedule require no account. The simulated time no longer starts a match; the assigned judge must trigger the real API. Data never comes from the real registration forms. Product accounts, staffing directory, active-season desk, phased judging, and display routes are development checkpoints, not final acceptance.

For an isolated offline synthetic product use a **new** dedicated data directory with SNCMS_OFFLINE_PRODUCT=1 in addition to the existing HTTPS/TLS setup. A legacy fixture database cannot silently be converted; the product marker and registration key are local only. No live site is authorized by this repository. Cloud product routes are gated by an explicit synthetic runtime flag and require an independently provisioned test D1 dataset and acceptance.
