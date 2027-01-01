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

When a variable gets a new name, list the old one in `renamed`. The app then refuses to start and names the new variable, unless both have the same value.

```ts
checkConfig({ core: [coreBase], service, renamed: { NOTES_PUBLIC_URL: 'PUBLIC_URL' } })
```

When a variable is gone without a new name, list it in `retired` with what to do instead. The app starts and warns. The warning never shows the value.

```ts
checkConfig({ core: [coreBase], service, retired: { NOTES_ADMIN_TOKEN: 'Sign in with the account from the first setup.' } })
```

`composeEnvironment` reads the output of `docker compose config --format json`, so that you can check the merged configuration before a deploy. `extendFragment` adds defaults that apply only when `DEPLOYMENT_MODE` is not `cloud`, and old names as aliases if you cannot reject them yet.

## Documentation

- [sillplate README](https://github.com/jang2162/sillplate/blob/main/README.md)
- [Service setup guide (Korean)](https://github.com/jang2162/sillplate/blob/main/docs/guides/service-setup.md)
- [Stage 0 implementation decisions (Korean)](https://github.com/jang2162/sillplate/blob/main/docs/adr/0008-stage0-implementation.md)

## License

MIT License. See [LICENSE](https://github.com/jang2162/sillplate/blob/main/LICENSE) for details.
