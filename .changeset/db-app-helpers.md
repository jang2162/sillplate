---
'@sillplate/db': patch
---

**`@sillplate/config` 0.3.0이 필요합니다. `@sillplate/*` 다섯 패키지를 한 번에 올리세요.** 이 패키지만 올리면 `@sillplate/config`가 두 벌 설치되어 시크릿 가림이 조용히 빠질 수 있습니다.

새 core 마이그레이션은 없습니다. 올리거나 되돌릴 때 DB를 건드리지 않습니다.

- `databaseFailure(err)`: DB에 닿지 못한 오류를 가릅니다. `unavailable`은 아무것도 보내지 않은 것, `interrupted`는 반영됐는지 모르는 것입니다. `registerCore`의 `mapError`에서 503으로 옮기는 데 씁니다.
- `createProbeDb(config)`: `/ready`만 쓰는 작은 풀입니다. `dbReadiness(pool, sources, { service })`는 서비스의 남은 마이그레이션까지 봅니다.
- `withTenantClient`, `withSystemClient`: Kysely가 아닌 도구(Drizzle, `pg`)로 쓰는 `withTenant`, `withSystem`입니다.
- `withTenant`, `withSystem`에 선택 인자 `{ isolationLevel }`을 더했습니다.
- `withAllOrgs(db, work)`: RLS를 켠 뒤의 마이그레이션에서 모든 조직의 행을 고칩니다. 감싸지 않으면 `single` 모드에서 오류 없이 0행을 고칩니다.
- `grantAppLogin({ pool, login, password, grants })`: 앱 전용 DB 로그인을 만들고 권한을 줍니다. `org_id`가 있는 테이블은 `beforeOrg: true`를 적지 않으면 거절합니다.
- `dbConfig`에 값의 타입이 살아 있고 `DbValues`를 내보냅니다.
