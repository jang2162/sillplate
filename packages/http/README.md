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

Apps that serve their own UI pass `notFoundHandler: false` to `registerCore` and set their own 404 handler. Apps with an existing login under `/api/auth/*` list it in `allowReserved`, on `registerCore` for Fastify or `checkRoutes` for Hono. `mapError` turns errors from other libraries into problem responses. `clientAddress` reads the client IP address from `TRUST_PROXY` outside Fastify, and `trustsProxy` tells whether the peer is one of those proxies. `publicConfig` can be async.

`HttpProblem` and the `problems` helpers accept `reason`, `params`, and `userMessage` in addition to the common `code`.

```ts
throw problems.notFound({ reason: 'note_not_found', params: { path } })
```

## Documentation

- [sillplate README](https://github.com/jang2162/sillplate/blob/main/README.md)
- [Service setup guide (Korean)](https://github.com/jang2162/sillplate/blob/main/docs/guides/service-setup.md)
- [Stage 0 implementation decisions (Korean)](https://github.com/jang2162/sillplate/blob/main/docs/adr/0008-stage0-implementation.md)

## License

MIT License. See [LICENSE](https://github.com/jang2162/sillplate/blob/main/LICENSE) for details.
