---
'@sillplate/db': patch
---

새 core 마이그레이션은 없다. 올리거나 되돌릴 때 DB를 건드리지 않는다.

- `databaseFailure(err)`: DB에 닿지 못한 오류를 가른다. `unavailable`은 아무것도 보내지 않은 것, `interrupted`는 반영됐는지 모르는 것이다. `registerCore`의 `mapError`에서 503으로 옮기는 데 쓴다.
- `createProbeDb(config)`: `/ready`만 쓰는 작은 풀. `dbReadiness(pool, sources, { service })`는 서비스의 남은 마이그레이션까지 본다.
- `withTenantClient`, `withSystemClient`: Kysely가 아닌 도구(Drizzle, `pg`)로 쓰는 `withTenant`, `withSystem`.
- `withTenant`, `withSystem`에 선택 인자 `{ isolationLevel }`을 더했다.
- `withAllOrgs(db, work)`: RLS를 켠 뒤의 마이그레이션에서 모든 조직의 행을 고친다. 감싸지 않으면 `single` 모드에서 오류 없이 0행을 고친다.
- `grantAppLogin({ pool, login, password, grants })`: 앱 전용 DB 로그인을 만들고 권한을 준다. `org_id`가 있는 테이블은 `beforeOrg: true`를 적지 않으면 거절한다.
