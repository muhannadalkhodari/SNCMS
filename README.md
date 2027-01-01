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
