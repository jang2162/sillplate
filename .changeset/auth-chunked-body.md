---
'@sillplate/auth': patch
---

`mountAuth` no longer answers 500 to a body without `Content-Length` when `@hono/node-server` runs with `overrideGlobalObjects: false`.
