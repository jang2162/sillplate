# @sillplate/db

PostgreSQL migrations, tenant row-level security, and Kysely helpers for sillplate services

## Overview

`runMigrations` applies SQL migrations recorded in the `core` schema and blocks concurrent runs with an advisory lock. `withTenant` and `withSystem` run queries under row-level security (RLS) so that one organization cannot read another's rows. `dbReadiness` reports whether the database is reachable and migrated. `withTenantClient` and `withSystemClient` do the same for tools other than Kysely. The package ships its SQL migrations in `migrations/`.

This package is part of [sillplate](https://github.com/jang2162/sillplate/blob/main/README.md), shared TypeScript libraries for SaaS services built on Node.js and PostgreSQL.

## Installation

Requirements: Node.js 24 or later, PostgreSQL 16 or later

```bash
pnpm add @sillplate/db
```

## Usage

The reference app runs migrations and checks the mode in [`examples/reference-app/src/cli.ts`](https://github.com/jang2162/sillplate/blob/main/examples/reference-app/src/cli.ts).

The server can close pooled connections, such as during a database restart or after a network failure. `createDb` handles the resulting errors so that they do not crash the process. This covers idle connections and connections in use by a transaction or `pool.connect()`. A query that was running on the lost connection still fails and its caller gets the error. The pool discards the broken connection, after it is released if it was in use, and opens a new one on the next query. Pass `onError` to send these errors to your logger. `onError` is called at most once per lost connection. It is not called when the connection drops during `pool.query()`, where only the caller gets the error. The error does not carry the `client` property that `pg-pool` attaches. Without `onError`, `createDb` writes the error code and message to `console.error`.

```ts
const handle = createDb(config, { onError: (err) => logger.warn(`database connection lost: ${err.message}`) })
```

`createDb` sets no time limits by default. Pass `connectionTimeoutMs` and `queryTimeoutMs` so that requests do not wait forever when the database hangs. Do not run migrations on a pool with `queryTimeoutMs`. `runMigrations` rejects it. `databaseFailure` tells whether an error means that the database could not be reached, so that the app can answer 503.

Use the pool from `createProbeDb` for `/ready`. It answers even when the request pool is full. `grantAppLogin` creates the database login that the server uses and grants it only the listed tables.

`@sillplate/db/lock` has two locks for apps that must run as one process: `lockDirectory` for a folder and `acquireServerLock` for a database.

Pass `before` to `withTenant` or `withTenantClient` to read or lock a table that the organization role cannot see, such as the session of the request. It runs in the same transaction, before the role changes.

An app starts and stays ready when a newer version has already migrated the database, so you can roll back to the previous release. Only `runMigrations` refuses to run in that case.

Two SQL functions help services that already have data. `core.grant_tenant_access` grants table access before you enable RLS. `core.grant_app_login` prepares a login that is not a superuser for the running app.

## Documentation

- [sillplate README](https://github.com/jang2162/sillplate/blob/main/README.md)
- [Service setup guide (Korean)](https://github.com/jang2162/sillplate/blob/main/docs/guides/service-setup.md)
- [Adopting core in an existing service (Korean)](https://github.com/jang2162/sillplate/blob/main/docs/adr/0010-adopting-existing-services.md)
- [Stage 0 implementation decisions (Korean)](https://github.com/jang2162/sillplate/blob/main/docs/adr/0008-stage0-implementation.md)

## License

MIT License. See [LICENSE](https://github.com/jang2162/sillplate/blob/main/LICENSE) for details.
