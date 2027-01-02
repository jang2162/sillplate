---
'@sillplate/auth': minor
---

Connect a CLI or an app by approving it in a signed-in browser. Everything here is optional and there is no migration.

- `connect` in `createAuth` adds `/api/auth/connect/*`. The program starts a request, the browser approves it and gets a six-digit number, and the program trades the number for whatever your `issue` returns. Import `@sillplate/auth/connect` and `@sillplate/auth/connect/node` in the program and bundle them.
- `useConnect` in `@sillplate/auth/react` is the state of the approval screen. It approves once per press, refuses an account other than the one on the screen, keeps the link and the number out of the address and the history, and ends the number by the server's clock.
- `auth.passwordAlone` checks a password for a route that returns a token. It refuses people who need a second factor and tells them apart from people who still have to enrol.
- `auth.holdSession` keeps a session from ending until a save commits. Call it in the new `before` option of `withTenant` and `withTenantClient`.
- `adoptAccounts` takes `passkeys` from a previous login. They keep working for the account they belonged to.
- After a password change, no sign-in that began with the previous password is left.
- Ending sessions now locks them before the account. A password change or a second-factor change could deadlock with a transaction that held the session.
- `onEvent` can also get `auth.connect_approved`, `auth.connect_denied`, `auth.connected` and `auth.connect_failed` when `connect` is set.
