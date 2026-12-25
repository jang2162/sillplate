---
'@sillplate/testing': patch
---

- `findUnguardedOrgRoutes({ routes, request, fill, public })`: 조직 확인을 빠뜨린 라우트를 찾는다. 라우트는 `recordRoutes(app)`(Fastify, 라우트를 등록하기 전에)나 `routesOf(app)`(Hono)로 모은다.
- `findUnprotectedTables(pool, { withoutOrg, exempt })`: RLS, `FORCE`, 정책이 빠진 테이블과 `org_id`를 빠뜨린 테이블을 찾는다.
- `createTestDatabase(url, { template })`: 마이그레이션한 DB를 본떠 새 DB를 만든다.
