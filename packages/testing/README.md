# @sillplate/testing

Testcontainers PostgreSQL helpers for testing sillplate services

## Overview

`startPostgres` starts a PostgreSQL 16 container with Testcontainers, once per test file. `createTestDatabase` creates a database with a random name on that server when a test needs isolation. `createTestAppLogin` creates a login that is not a superuser, so that a query that skips `withTenant` fails in tests. `findUnguardedOrgRoutes` finds organization routes that skip the login or organization check, and `findUnprotectedTables` finds tables without a tenant policy. Docker is required.

`checkSetupContract` from `@sillplate/testing/setup-contract` checks a running server from the outside: first setup, sign-in, sessions, limits, and recovery. It needs only an address, the log, and a way to run commands, so the server can be written in any language. Run it on an empty server only.

This package is part of [sillplate](https://github.com/jang2162/sillplate/blob/main/README.md), shared TypeScript libraries for SaaS services built on Node.js and PostgreSQL.

## Installation

Requirements: Node.js 24 or later

```bash
pnpm add @sillplate/testing
```

## Usage

The `@sillplate/db` tests use these helpers in [`packages/db/test`](https://github.com/jang2162/sillplate/tree/main/packages/db/test).

## Documentation

- [sillplate README](https://github.com/jang2162/sillplate/blob/main/README.md)
- [Service setup guide (Korean)](https://github.com/jang2162/sillplate/blob/main/docs/guides/service-setup.md)
- [First setup contract (Korean)](https://github.com/jang2162/sillplate/blob/main/docs/guides/setup-contract.md)
- [Stage 0 implementation decisions (Korean)](https://github.com/jang2162/sillplate/blob/main/docs/adr/0008-stage0-implementation.md)

## License

MIT License. See [LICENSE](https://github.com/jang2162/sillplate/blob/main/LICENSE) for details.
