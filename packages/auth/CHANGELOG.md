# @sillplate/auth

## 0.1.0

### Minor Changes

- 5bdc9b2: First release. A self-hosted service starts with a setup key from its log, and people sign in with a password.
  
  - `createAuth` with `registerAuth` (Fastify) or `mountAuth` (Hono): first setup, sign-in, sessions, password change, and account recovery, as described in the [setup contract](https://github.com/jang2162/sillplate/blob/main/docs/guides/setup-contract.md).
  - `runAuthCommand`: `setup key` and `admin create`, `list`, `grant`, `reset-link`.
  - `adoptAccounts` and `adoptInstance`: move the accounts of an existing service without signing people out or breaking its tokens.
  - `@sillplate/auth/react`: the state, requests, and messages of the screens, without any styling.
  
  Add the `.pnpmfile.cjs` from the [service guide](https://github.com/jang2162/sillplate/blob/main/docs/guides/service-setup.md) before you install. Without it, pnpm installs dev tools such as vitest for production, because Better Auth lists them as optional peers.
