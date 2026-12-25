# @sillplate/config

Environment variable schema, config loading, and secret encryption for sillplate services

## Overview

Define environment variables once with Zod 4 and the `env()` metadata helper. `loadConfig` reports every invalid value at once. The same schema renders `.env.example`, the configuration docs, and the public config. `createSecretBox` encrypts secrets stored in the database with AES-256-GCM. It encrypts with the first key and still decrypts values written with older keys.

This package is part of [sillplate](https://github.com/jang2162/sillplate/blob/main/README.md), shared TypeScript libraries for SaaS services built on Node.js and PostgreSQL.

## Installation

Requirements: Node.js 24 or later

```bash
pnpm add @sillplate/config
```

## Usage

The reference app builds its configuration in [`examples/reference-app/src/config.ts`](https://github.com/jang2162/sillplate/blob/main/examples/reference-app/src/config.ts). The core variables are listed in [Core configuration (Korean)](https://github.com/jang2162/sillplate/blob/main/docs/guides/configuration.md).

Use `extendFragment` when a deployed service moves to the core variables. It adds old names as aliases and defaults that apply only when `DEPLOYMENT_MODE` is not `cloud`.

```ts
const base = extendFragment(coreBase, {
  PUBLIC_URL: { aliases: ['NOTES_PUBLIC_URL'], selfhostDefault: 'http://localhost:3000' },
})
```

## Documentation

- [sillplate README](https://github.com/jang2162/sillplate/blob/main/README.md)
- [Service setup guide (Korean)](https://github.com/jang2162/sillplate/blob/main/docs/guides/service-setup.md)
- [Stage 0 implementation decisions (Korean)](https://github.com/jang2162/sillplate/blob/main/docs/adr/0008-stage0-implementation.md)

## License

MIT License. See [LICENSE](https://github.com/jang2162/sillplate/blob/main/LICENSE) for details.
