# @sillplate/auth

## 0.2.2

### Patch Changes

- 3bf18de: `mountAuth` no longer answers 500 to a body without `Content-Length` when `@hono/node-server` runs with `overrideGlobalObjects: false`.

## 0.2.1

### Patch Changes

- 7b0eb4b: `createAuth({ language: 'en' })` writes the setup notice, the output of the commands, the field errors and the warnings in English. The default stays Korean.
  
  - `authUsageIn('en')` is the English usage text. `authUsage` is unchanged.
  - `adoptAccounts({ language: 'en' })` and `askNewPassword(input, output, 'en')` do the same for their own texts.
  - The texts of `@sillplate/auth/react` do not follow this option. Change them with `createAuthClient({ messages })`.

## 0.2.0

### Minor Changes

- 694f801: Second factor and passkeys. Services that do not pass `secondFactor` keep working as before.
  
  - `createAuth({ secondFactor: { encryptionKeys } })` lets people add an authenticator app (with ten one-time recovery codes) and passkeys. `encryptionKeys` is `SECRET_ENCRYPTION_KEYS` from `encryptionConfig`, a new required variable for services that did not use that fragment. The first setup then offers `password_and_second_factor`, which requires it for everyone.
  - An account with a second factor never opens with the password alone: not at sign-in, after a recovery link or a password change, with an old cookie, or from a client that sends the password.
  - `admin reset-link <username> --reset-2fa` prints a link that also drops the second factor when it is used.
  - `admin sign-in-policy [password|password-and-second-factor]` shows or changes what the first setup chose. Running servers follow without a restart: new sign-ins at once, existing sessions within ten seconds. It names the accounts that have no second factor yet.
  - Somebody who signs in with no recovery codes left gets new ones (`recoveryCodesLeft: 0`, and the `recovery_codes` step of `useSignIn`).
  - `@sillplate/auth/react`: `useSignIn`, `useEnrollment`, `useConfirmation` and `useSecurity`.
  - A database error while checking the current password no longer counts as a wrong attempt.
  - `checkSetupContract` also checks the second factor of a server that offers it.
  
  **Breaking in `@sillplate/auth/react`:** `signIn` and `finishSetup` of the client now return the result of the sign-in (`{ status, … }`), not the user. Only `status: 'signed_in'` means that somebody signed in. Replace `useAuthRequest(client.signIn, …)` with `useSignIn`. `useSetup` still calls `onDone(user)`.
  
  Call `parseAuthCommand` before your own `parseArgs`, or strict parsing rejects `--reset-2fa`.
  
  Run `migrate`: this adds `0002_second_factor.sql`. If you roll back to 0.1, people who turned on a second factor cannot sign in until you upgrade again.

## 0.1.0

### Minor Changes

- 5bdc9b2: First release. A self-hosted service starts with a setup key from its log, and people sign in with a password.
  
  - `createAuth` with `registerAuth` (Fastify) or `mountAuth` (Hono): first setup, sign-in, sessions, password change, and account recovery, as described in the [setup contract](https://github.com/jang2162/sillplate/blob/main/docs/guides/setup-contract.md).
  - `runAuthCommand`: `setup key` and `admin create`, `list`, `grant`, `reset-link`.
  - `adoptAccounts` and `adoptInstance`: move the accounts of an existing service without signing people out or breaking its tokens.
  - `@sillplate/auth/react`: the state, requests, and messages of the screens, without any styling.
  
  Add the `.pnpmfile.cjs` from the [service guide](https://github.com/jang2162/sillplate/blob/main/docs/guides/service-setup.md) before you install. Without it, pnpm installs dev tools such as vitest for production, because Better Auth lists them as optional peers.
