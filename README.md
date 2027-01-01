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
