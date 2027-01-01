---
'@sillplate/auth': minor
---

A service can take part in sign-in. Everything here is optional, and a service that uses none of it keeps working as before. There is no new migration.

- `auth.peekSession(request)` tells who opened a WebSocket without changing anything. Calling `authenticate` in a handshake extended the session but not the cookie, so the cookie of an active person ran out first. `fromIncoming` turns a Node.js request into the argument.
- `onSessionsEnded(ids)` names the sessions this process ended, after the commit. `auth.liveSessions(ids)` tells in one query which sessions still work, including what a command or another instance ended.
- `auth.endSessions(userId, { keep })` signs a person out.
- `blockSignIn` keeps an account out of every way to sign in. It is asked only after the password, the passkey or the recovery key was right, so nobody else can tell a blocked account apart. Such an answer is 403 with `reason: 'account_blocked'` and your `userMessage`.
- `auth.createAccount(client, …)` creates an account inside the transaction of the service. A rollback leaves nothing behind, and a taken username or email does not abort the transaction.
- `saveAccount` lets the service add its own row for the first administrator and for `admin create`, in the same transaction.
- `auth.revokeRecoveryLink(userId)` withdraws a recovery link.
- `secrets renew` encrypts the secrets of authenticator apps again with the first key in `SECRET_ENCRYPTION_KEYS`. Run it before you remove an old key. It exits with 1 and counts what is left while an old key is still needed.
- `AuthError` of `@sillplate/auth/react` has a `reason`. When the server sends a reason the page does not know together with a `userMessage`, the message is shown as it is.
