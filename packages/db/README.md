# @sillplate/db

PostgreSQL migrations, tenant row-level security, and Kysely helpers for sillplate services

## Overview

`runMigrations` applies SQL migrations recorded in the `core` schema and blocks concurrent runs with an advisory lock. `withTenant` and `withSystem` run queries under row-level security (RLS) so that one organization cannot read another's rows. `dbReadiness` reports whether the database is reachable and migrated. The package ships its SQL migrations in `migrations/`.

This package is part of [sillplate](https://github.com/jang2162/sillplate/blob/main/README.md), shared TypeScript libraries for SaaS services built on Node.js and PostgreSQL.

## Installation

Requirements: Node.js 24 or later, PostgreSQL 16 or later

```bash
pnpm add @sillplate/db
```

## Usage

The reference app runs migrations and checks the mode in [`examples/reference-app/src/cli.ts`](https://github.com/jang2162/sillplate/blob/main/examples/reference-app/src/cli.ts).

`createDb` handles errors from idle pooled connections, so a database restart or a dropped connection does not crash the process. The pool discards the broken connection and opens a new one on the next query. Pass `onError` to send these errors to your logger. Without it, `createDb` writes the error code and message to `console.error`.

```ts
const handle = createDb(config, { onError: (err) => logger.warn(`idle database connection lost: ${err.message}`) })
```

## Documentation

- [sillplate README](https://github.com/jang2162/sillplate/blob/main/README.md)
- [Service setup guide (Korean)](https://github.com/jang2162/sillplate/blob/main/docs/guides/service-setup.md)
- [Stage 0 implementation decisions (Korean)](https://github.com/jang2162/sillplate/blob/main/docs/adr/0008-stage0-implementation.md)

## License

MIT License. See [LICENSE](https://github.com/jang2162/sillplate/blob/main/LICENSE) for details.
