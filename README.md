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
