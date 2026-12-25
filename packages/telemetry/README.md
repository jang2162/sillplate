# @sillplate/telemetry

pino logging and OpenTelemetry tracing setup for sillplate services

## Overview

`createLogger` creates a pino logger that redacts authorization headers, cookies, and `password` and `secret` fields. It also leaves out row values and query parameters from logged errors. `safeError` from `@sillplate/telemetry/error` applies the same rule without loading pino. `startTelemetry` from `@sillplate/telemetry/otel` starts OpenTelemetry auto-instrumentation and exports traces over OTLP/HTTP. Import `@sillplate/telemetry/config` and `@sillplate/telemetry/otel` in the preload script so that pino is not loaded before the instrumentation hooks.

This package is part of [sillplate](https://github.com/jang2162/sillplate/blob/main/README.md), shared TypeScript libraries for SaaS services built on Node.js and PostgreSQL.

## Installation

Requirements: Node.js 24 or later

```bash
pnpm add @sillplate/telemetry
```

## Usage

The reference app starts tracing in [`examples/reference-app/src/instrument.ts`](https://github.com/jang2162/sillplate/blob/main/examples/reference-app/src/instrument.ts).

## Documentation

- [sillplate README](https://github.com/jang2162/sillplate/blob/main/README.md)
- [Service setup guide (Korean)](https://github.com/jang2162/sillplate/blob/main/docs/guides/service-setup.md)
- [Stage 0 implementation decisions (Korean)](https://github.com/jang2162/sillplate/blob/main/docs/adr/0008-stage0-implementation.md)

## License

MIT License. See [LICENSE](https://github.com/jang2162/sillplate/blob/main/LICENSE) for details.
