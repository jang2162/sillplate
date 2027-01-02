# @sillplate/auth

## 0.5.0

### Minor Changes

- 4be05aa: Connect a CLI or an app by approving it in a signed-in browser. Everything here is optional and there is no migration.
  
  - `connect` in `createAuth` adds `/api/auth/connect/*`. The program starts a request, the browser approves it and gets a six-digit number, and the program trades the number for whatever your `issue` returns. Import `@sillplate/auth/connect` and `@sillplate/auth/connect/node` in the program and bundle them.
  - `useConnect` in `@sillplate/auth/react` is the state of the approval screen. It approves once per press, refuses an account other than the one on the screen, keeps the link and the number out of the address and the history, and ends the number by the server's clock.
  - `auth.passwordAlone` checks a password for a route that returns a token. It refuses people who need a second factor and tells them apart from people who still have to enrol.
  - `auth.holdSession` keeps a session from ending until a save commits. Call it in the new `before` option of `withTenant` and `withTenantClient`.
  - `adoptAccounts` takes `passkeys` from a previous login. They keep working for the account they belonged to.
  - After a password change, no sign-in that began with the previous password is left.
  - Ending sessions now locks them before the account. A password change or a second-factor change could deadlock with a transaction that held the session.
  - `onEvent` can also get `auth.connect_approved`, `auth.connect_denied`, `auth.connected` and `auth.connect_failed` when `connect` is set.

### Patch Changes

- Updated dependencies [4be05aa]
- Updated dependencies [4be05aa]
  - @sillplate/db@0.3.0
  - @sillplate/config@0.3.3

## 0.4.0

### Minor Changes

- 904b9ef: An app whose web view cannot use passkeys can sign in through the browser. Turn it on with `createAuth({ appSignIn: true })` once you have drawn the two screens. Leave it out and nothing changes.
  
  - The app starts a request and opens `/sign-in/app#<request>` in the browser. The browser asks for a new passkey signature for that request, even when it is already signed in, and gets a six-digit number. The app signs in with the number together with a secret only it holds. The browser gets no session.
  - A request lasts five minutes, works once, and takes five wrong numbers. A link from somebody else changes nothing in the app.
  - `@sillplate/auth/react` adds `useAppSignIn` for the app, `useAppApproval` for the browser, and `continueWith` on `useSignIn`.
  - `auth.login_succeeded` and `auth.login_failed` events carry `throughBrowser: true` for these sign-ins.
  
  There is no new migration.

## 0.3.1

### Patch Changes

- d2e8876: `secrets renew` fails when the server knows only one key. It used to say that signing in no longer needs the old keys, even when `docker compose restart` had kept the new key from being read. Removing the old key then broke every authenticator app. The command now names the key it knows, says to restart with `docker compose up -d`, and exits with 1. With two or more keys nothing changes.
  
  `auth.renewSecrets()` reports this as `onlyKey: true`.

## 0.3.0

### Minor Changes

- 4ab098d: A service can take part in sign-in. Everything here is optional, and a service that uses none of it keeps working as before. There is no new migration.
  
  - `auth.peekSession(request)` tells who opened a WebSocket without changing anything. Calling `authenticate` in a handshake extended the session but not the cookie, so the cookie of an active person ran out first. `fromIncoming` turns a Node.js request into the argument.
  - `onSessionsEnded(ids)` names the sessions this process ended, after the commit. `auth.liveSessions(ids)` tells in one query which sessions still work, including what a command or another instance ended.
  - `auth.endSessions(userId, { keep })` signs a person out.
  - `blockSignIn` keeps an account out of every way to sign in. It is asked only after the password, the passkey or the recovery key was right, so nobody else can tell a blocked account apart. Such an answer is 403 with `reason: 'account_blocked'` and your `userMessage`.
  - `auth.createAccount(client, …)` creates an account inside the transaction of the service. A rollback leaves nothing behind, and a taken username or email does not abort the transaction.
  - `saveAccount` lets the service add its own row for the first administrator and for `admin create`, in the same transaction.
  - `auth.revokeRecoveryLink(userId)` withdraws a recovery link.
  - `secrets renew` encrypts the secrets of authenticator apps again with the first key in `SECRET_ENCRYPTION_KEYS`. Run it before you remove an old key. It exits with 1 and counts what is left while an old key is still needed.
  - `AuthError` of `@sillplate/auth/react` has a `reason`. When the server sends a reason the page does not know together with a `userMessage`, the message is shown as it is.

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
