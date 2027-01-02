---
'@sillplate/db': minor
---

Add `before` to `withTenant` and `withTenantClient`. It runs in the same transaction before the role and the organization are set, so it can lock a row that the organization role cannot read.
