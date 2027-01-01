---
'@sillplate/db': patch
---

`enterTenantClient(client, orgId, mode)`: 이미 열린 트랜잭션을 조직 하나로 좁힙니다. `@sillplate/auth`가 첫 설정의 트랜잭션에서 서비스의 함수를 부를 때 씁니다. 서비스는 그대로 `withTenant`, `withTenantClient`를 쓰면 됩니다.
