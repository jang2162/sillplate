---
'@sillplate/auth': minor
'@sillplate/testing': patch
---

Second factor and passkeys. Services that do not pass `secondFactor` keep working as before.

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
