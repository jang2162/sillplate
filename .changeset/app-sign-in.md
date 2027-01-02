---
'@sillplate/auth': minor
---

An app whose web view cannot use passkeys can sign in through the browser. Turn it on with `createAuth({ appSignIn: true })` once you have drawn the two screens. Leave it out and nothing changes.

- The app starts a request and opens `/sign-in/app#<request>` in the browser. The browser asks for a new passkey signature for that request, even when it is already signed in, and gets a six-digit number. The app signs in with the number together with a secret only it holds. The browser gets no session.
- A request lasts five minutes, works once, and takes five wrong numbers. A link from somebody else changes nothing in the app.
- `@sillplate/auth/react` adds `useAppSignIn` for the app, `useAppApproval` for the browser, and `continueWith` on `useSignIn`.
- `auth.login_succeeded` and `auth.login_failed` events carry `throughBrowser: true` for these sign-ins.

There is no new migration.
