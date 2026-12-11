---
'@sillplate/http': minor
---

서비스가 조직 리소스 라우트를 `/api/v1/orgs/{orgSlug}/<서비스 리소스>`(예: `/api/v1/orgs/:orgSlug/notes`)에 등록할 수 있습니다. 전에는 `registerCore`(Fastify)와 `checkRoutes`(Hono)가 `/api/v1/orgs` 아래 라우트를 모두 거부했습니다. 이제 core가 예약하는 것은 `/api/v1/orgs`, `/api/v1/orgs/{orgSlug}`, 그리고 그 아래의 core 리소스 이름(`members`, `billing`, `settings` 등)뿐입니다. 이름 목록은 새로 내보내는 `RESERVED_ORG_RESOURCES`에 있고, 조직 경로 접두어는 `ORG_RESOURCES_PREFIX`로 내보냅니다.

`{orgSlug}` 자리는 파라미터 이름(`:orgSlug`, `:slug`)이나 고정 slug(`acme`)와 상관없이 검사합니다. 리소스 이름 자리가 파라미터나 와일드카드인 라우트(`/api/v1/orgs/:orgSlug/:resource`, `/api/v1/orgs/:orgSlug/*`)는 core 이름과도 맞으므로 계속 거부합니다.

`RESERVED_PATHS`에서 `/api/v1/orgs`가 빠졌습니다. 조직 경로의 예약 여부는 `RESERVED_PATHS`만으로 알 수 없으니 `isReservedPath()`로 확인하세요.
