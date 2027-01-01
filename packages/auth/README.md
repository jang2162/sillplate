# @sillplate/auth

First setup, password sign-in, sessions, and account recovery for sillplate services

## Overview

A new server prints a one-time link to its log. Whoever opens the link names the organization and creates the first administrator. Until then, every API answers 401. No password or admin token goes into an environment variable.

After that, people sign in with a username and a password. A signed cookie is the only way to use a session, so the values stored in the database are not enough to sign in. Wrong passwords are limited by address and account, and a browser that signed in before is counted on its own so that outsiders cannot lock the owner out. An administrator who lost the password gets a one-time link from a command on the server.

The package also moves accounts from a service that already has a login. Old password hashes and old cookies keep working, and you can roll back to the previous release.

Password checks and session cookies use [Better Auth](https://better-auth.com), pinned to an exact version. Only the routes in the contract are open.

This package is part of [sillplate](https://github.com/jang2162/sillplate/blob/main/README.md), shared TypeScript libraries for SaaS services built on Node.js and PostgreSQL.

## Installation

Requirements: Node.js 24 or later, PostgreSQL 16 or later

With pnpm, first add the `.pnpmfile.cjs` from the [Service setup guide (Korean)](https://github.com/jang2162/sillplate/blob/main/docs/guides/service-setup.md#로그인). Better Auth lists many optional peers. Without the file, pnpm takes vitest and react-dom from your dev dependencies and installs them for production.

```bash
pnpm add @sillplate/auth
```

Install the framework you use. Both are optional peer dependencies.

```bash
pnpm add fastify   # or: pnpm add hono
```

## Usage

The reference app creates the shared instance in [`examples/reference-app/src/auth.ts`](https://github.com/jang2162/sillplate/blob/main/examples/reference-app/src/auth.ts), registers it in `server.ts`, and adds the `setup` and `admin` commands in `cli.ts`.

```ts
const auth = createAuth({ pool, config, service: { name: 'notes', command: 'notes' } })
await registerAuth(app, auth) // after registerCore, before your routes
await app.listen({ port: config.PORT })
await auth.announceSetup((line) => process.stdout.write(`${line}\n`)) // never pass a logger
```

`sessionOf` returns the person who signed in, or `null`. It rejects requests that change state from another site. It does not read `Authorization`: check your own API tokens first.

Add `authSource` after `coreDbSource` when you run migrations, and pass `authGrants` to `grantAppLogin`. Import `authConfig` from `@sillplate/auth/config` to add `AUTH_SECRET` to your configuration schema.

Set `TRUST_PROXY` behind a proxy. Without it everyone shares the address of the proxy. The server warns when it sees this.

`@sillplate/auth/react` holds the state and requests of the setup, sign-in and recovery screens. You draw the screens. It moves a page opened over http to https before you show a password field, and it keeps the key from the link out of the address bar. It pulls in no server code and needs only React, an optional peer dependency.

```tsx
const page = useAuthConfig()
if (page.status === 'ready' && page.config.setup?.required) return <SetupForm config={page.config} /> // calls useSetup
```

## Documentation

- [sillplate README](https://github.com/jang2162/sillplate/blob/main/README.md)
- [Service setup guide (Korean)](https://github.com/jang2162/sillplate/blob/main/docs/guides/service-setup.md)
- [First setup contract (Korean)](https://github.com/jang2162/sillplate/blob/main/docs/guides/setup-contract.md)
- [First setup and sign-in decisions (Korean)](https://github.com/jang2162/sillplate/blob/main/docs/adr/0011-first-setup-and-sign-in.md)

## License

MIT License. See [LICENSE](https://github.com/jang2162/sillplate/blob/main/LICENSE) for details.
