# @sillplate/auth

First setup, sign-in with a second factor, sessions, and account recovery for sillplate services

## Overview

A new server prints a one-time link to its log. Whoever opens the link names the organization and creates the first administrator. Until then, every API answers 401. No password or admin token goes into an environment variable.

After that, people sign in with a username and a password. A signed cookie is the only way to use a session, so the values stored in the database are not enough to sign in. Wrong passwords are limited by address and account, and a browser that signed in before is counted on its own so that outsiders cannot lock the owner out. An administrator who lost the password gets a one-time link from a command on the server.

A service can also offer a second factor: an authenticator app with one-time recovery codes, and passkeys. Once an account turns it on, no path opens that account with the password alone: not sign-in, not a recovery link, not an old cookie, not a client that sends the password. The first setup can require it for everyone.

The package also moves accounts from a service that already has a login. Old password hashes and old cookies keep working, and you can roll back to the previous release.

Password checks and session cookies use [Better Auth](https://better-auth.com), and passkey signatures use [SimpleWebAuthn](https://simplewebauthn.dev). Both are pinned to exact versions. Only the routes in the contract are open.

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

Pass `secondFactor: { encryptionKeys: config.SECRET_ENCRYPTION_KEYS }` once your service has the screens for it. From then on the first setup offers "password and second factor", and a person who picks it cannot sign in without the enrolment screen.

Everything below is optional. Leave it out and nothing changes.

| You need to | Use |
| --- | --- |
| Check a WebSocket handshake, where no cookie can be set | `auth.peekSession(fromIncoming(socket.request))` |
| Close connections of ended sessions | `onSessionsEnded` for sessions this process ended, and `auth.liveSessions(ids)` every minute for the rest |
| Keep a disabled account out | `blockSignIn`. Save the change first, then call `auth.endSessions(userId)` |
| Create an account for an invitation | `auth.createAccount(client, …)` inside your own transaction |
| Add a row of your own for the first administrator and `admin create` | `saveAccount` |
| Withdraw a recovery link | `auth.revokeRecoveryLink(userId)` |
| Sign in to a desktop app with a passkey, which its web view cannot use | `appSignIn: true`, with `useAppSignIn` in the app and `useAppApproval` in the browser |
| Connect a CLI or an app that a person approves in a signed-in browser | `connect` on the server, `useConnect` on the approval screen, and `@sillplate/auth/connect` in the program |
| Keep a route that trades a password for a token | `auth.passwordAlone(request, input)`. It refuses people who need a second factor |
| Stop a slow save from committing after its session ended | `auth.holdSession(client, sessionId)` in the `before` option of `withTenant` |
| Carry over passkeys from your previous login | `passkeys` in `adoptAccounts` |
| Remove an old key from `SECRET_ENCRYPTION_KEYS` | Run `secrets renew` first. It fails while an authenticator app still needs the old key |

`onSessionsEnded` alone is not enough: sessions ended by a command or by another instance never reach it.

`@sillplate/auth/react` holds the state and requests of the setup, sign-in, second-factor, account-security and recovery screens. You draw the screens. It moves a page opened over http to https before you show a password field, and it keeps the key from the link out of the address bar. It pulls in no server code and needs only React, an optional peer dependency.

```tsx
const page = useAuthConfig()
if (page.status === 'ready' && page.config.setup?.required) return <SetupForm config={page.config} /> // calls useSetup
```

`@sillplate/auth/connect` runs in a CLI, a browser or an app, and `@sillplate/auth/connect/node` opens the browser and takes the answer on `127.0.0.1`. Bundle them into your CLI. As a dependency, this package would also install the server and database code.

## Documentation

- [sillplate README](https://github.com/jang2162/sillplate/blob/main/README.md)
- [Service setup guide (Korean)](https://github.com/jang2162/sillplate/blob/main/docs/guides/service-setup.md)
- [First setup contract (Korean)](https://github.com/jang2162/sillplate/blob/main/docs/guides/setup-contract.md)
- [First setup and sign-in decisions (Korean)](https://github.com/jang2162/sillplate/blob/main/docs/adr/0011-first-setup-and-sign-in.md)
- [Second factor and passkey decisions (Korean)](https://github.com/jang2162/sillplate/blob/main/docs/adr/0012-second-factor-and-passkeys.md)
- [How a service takes part in sign-in (Korean)](https://github.com/jang2162/sillplate/blob/main/docs/adr/0013-service-and-sign-in.md)
- [Signing in to an app through the browser (Korean)](https://github.com/jang2162/sillplate/blob/main/docs/adr/0014-app-sign-in.md)
- [Connecting a CLI or an app through the browser (Korean)](https://github.com/jang2162/sillplate/blob/main/docs/adr/0015-connecting-programs.md)

## License

MIT License. See [LICENSE](https://github.com/jang2162/sillplate/blob/main/LICENSE) for details.
