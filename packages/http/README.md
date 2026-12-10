# @sillplate/http

Health, readiness, and config routes with RFC 9457 errors for Fastify and Hono

## Overview

The framework-neutral handlers serve `/health`, `/ready`, and `/api/config`. Errors use the RFC 9457 problem details format and carry the request ID. Adapters are exported from `@sillplate/http/fastify` and `@sillplate/http/hono`.

This package is part of [sillplate](https://github.com/jang2162/sillplate/blob/main/README.md), shared TypeScript libraries for SaaS services built on Node.js and PostgreSQL.

## Installation

Requirements: Node.js 24 or later

```bash
pnpm add @sillplate/http
```

Install the framework you use. Both are optional peer dependencies.

```bash
pnpm add fastify   # or: pnpm add hono
```

## Usage

The reference app registers the core routes on Fastify in [`examples/reference-app/src/server.ts`](https://github.com/jang2162/sillplate/blob/main/examples/reference-app/src/server.ts).

## Documentation

- [sillplate README](https://github.com/jang2162/sillplate/blob/main/README.md)
- [Service setup guide (Korean)](https://github.com/jang2162/sillplate/blob/main/docs/guides/service-setup.md)
- [Stage 0 implementation decisions (Korean)](https://github.com/jang2162/sillplate/blob/main/docs/adr/0008-stage0-implementation.md)

## License

MIT License. See [LICENSE](https://github.com/jang2162/sillplate/blob/main/LICENSE) for details.
