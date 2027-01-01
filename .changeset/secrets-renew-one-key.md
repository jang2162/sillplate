---
'@sillplate/auth': patch
---

`secrets renew` fails when the server knows only one key. It used to say that signing in no longer needs the old keys, even when `docker compose restart` had kept the new key from being read. Removing the old key then broke every authenticator app. The command now names the key it knows, says to restart with `docker compose up -d`, and exits with 1. With two or more keys nothing changes.

`auth.renewSecrets()` reports this as `onlyKey: true`.
