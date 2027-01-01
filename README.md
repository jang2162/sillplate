**English** | [한국어](README.ko.md)

# sillplate

Shared TypeScript libraries (`@sillplate/*`) for developers building SaaS services

## Overview

Every SaaS service rebuilds the same foundation: config validation, database migrations, tenant isolation, HTTP error formats, and logs and traces. sillplate splits this foundation into packages so that services reuse the same rules. It is for teams that build services on Node.js and PostgreSQL and support both self-hosted and cloud deployments. Unlike a setup that needs extra infrastructure, a service built on it runs as one container plus one PostgreSQL, with no required Redis.

## Features

- Validate configuration from one environment variable schema and report every wrong value at once.
- Generate `.env.example` and the configuration docs from the same schema so docs and code stay in sync.
- Record PostgreSQL migrations in the `core` schema and block concurrent runs with a lock.
- Isolate organization data with row-level security (RLS) and access it safely through `withTenant` and `withSystem`.
- Add `/health`, `/ready`, `/api/config`, and RFC 9457 error responses to Fastify and Hono.
- Start a self-hosted server with a one-time setup link from its log, then sign in with a password, an authenticator app, or a passkey (`@sillplate/auth`).
- Record the request ID in logs and error responses, and send traces through OpenTelemetry auto-instrumentation.
- Test against a real PostgreSQL with Testcontainers.

## Installation

Requirements: Node.js 24 or later, pnpm, PostgreSQL 16 or later

Install the packages in your service.

```bash
pnpm add @sillplate/config @sillplate/db @sillplate/http @sillplate/telemetry
pnpm add -D @sillplate/testing
```

Verify the installation. The command prints `ok`.

```bash
node -e "import('@sillplate/config').then(() => console.log('ok'))"
```

`@sillplate/http` also needs Fastify 5 or Hono 4 in your service. See the [Service setup guide (Korean)](docs/guides/service-setup.md) for the full setup.

### Working in this repository

Clone the repository to run the reference app in the Quick Start or to contribute.

Requirements: Node.js 24 or later, pnpm, mise (installs the pinned Node.js and pnpm), Docker (needed to run the reference app and the database tests)

```bash
mise trust && mise install
pnpm install
```

Verify the installation. The command prints nothing when it succeeds.

```bash
pnpm typecheck
```

## Quick Start

Run the reference app (`examples/reference-app`) with Docker Compose.

1. Create a `.env` file with the required settings.

   ```bash
   sed -e 's|^PUBLIC_URL=.*|PUBLIC_URL=http://localhost:3000|' \
     -e "s|^AUTH_SECRET=.*|AUTH_SECRET=$(openssl rand -base64 32)|" \
     -e "s|^SECRET_ENCRYPTION_KEYS=.*|SECRET_ENCRYPTION_KEYS=k1:$(openssl rand -base64 32)|" \
     examples/reference-app/.env.example > examples/reference-app/.env
   ```

2. Start PostgreSQL, the migrations, and the app in order.

   ```bash
   docker compose -f examples/reference-app/compose.yaml up --build --wait
   ```

3. Check the status.

   ```bash
   curl http://localhost:3000/ready
   ```

   ```json
   {"status":"ready","checks":{"db":"ok","migrations":"ok"}}
   ```

When you are done, remove the containers and the volume.

```bash
docker compose -f examples/reference-app/compose.yaml down -v
```

## Configuration

The core environment variables are listed in a table in [Core configuration (Korean)](docs/guides/configuration.md). The reference app requires `PUBLIC_URL`, `AUTH_SECRET`, and `SECRET_ENCRYPTION_KEYS`.

## Documentation

- [Full guide (Korean)](docs/guides/saas-guidelines.md)
- [Core configuration (Korean)](docs/guides/configuration.md)
- [Service setup guide (Korean)](docs/guides/service-setup.md)
- [First setup contract (Korean)](docs/guides/setup-contract.md)

## Contributing

Issues and pull requests are welcome. Every commit in an outside contribution needs a DCO sign-off (`git commit -s`). See [CONTRIBUTING.md](CONTRIBUTING.md) for details.

## License

MIT License. See [LICENSE](LICENSE) for details.
