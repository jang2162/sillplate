---
'@sillplate/auth': patch
---

`createAuth({ language: 'en' })` writes the setup notice, the output of the commands, the field errors and the warnings in English. The default stays Korean.

- `authUsageIn('en')` is the English usage text. `authUsage` is unchanged.
- `adoptAccounts({ language: 'en' })` and `askNewPassword(input, output, 'en')` do the same for their own texts.
- The texts of `@sillplate/auth/react` do not follow this option. Change them with `createAuthClient({ messages })`.
