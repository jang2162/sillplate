# ADR-0006 API·오류 규칙

- 상태: **결정됨** (2026-12-07, 「결정 기록」의 항목 모두 제안대로 확정. 2026-12-08 「상태 코드와 공통 `code`」에 `bad_request` 추가. 2026-12-11 「경로」의 조직 경로 예약 범위 개정. 2026-12-25 예약 경로의 예외, 「세부 코드와 사람에게 보일 문구」, 나눠 주지 않는 목록 추가. 2026-12-26 항목마다의 `userMessage`, 응답 헤더, DB에 닿지 못한 오류, 클라이언트 IP 추가. 2027-01-01 `/api/auth/*`의 뜻 개정, `password_change_required` 삭제)
- 날짜: 2026-12-07 (개정 2026-12-08, 2026-12-11, 2026-12-25, 2026-12-26, 2027-01-01)
- 관련: ADR-0001(Zod → OpenAPI), ADR-0002(조직 식별, 권한, API 토큰), ADR-0003(웹훅 형식), ADR-0004(`/api/config`), saas-guidelines 「`saas` headless 라이브러리」(서버 API)

## 1. 맥락

- core 패키지가 각 서비스 안에 HTTP API를 붙인다: 인증, 조직·멤버, 감사 로그, 웹훅, API 토큰, SSO·SCIM, 설정(`/api/config`), 결제(`saas`).
- 서비스마다 API 방식이 다르다. ERDD는 tRPC, 나머지는 REST다.
- 고객은 API 토큰으로 core API와 서비스 API를 직접 호출한다(ADR-0002 「API 토큰과 서비스 계정」).

## 2. 적용 범위

| 대상 | 이 규칙 |
|---|---|
| core가 제공하는 API | **필수** |
| 서비스의 외부 공개 API (API 토큰으로 호출, 문서로 공개) | **필수** |
| 서비스 화면 전용 내부 API (tRPC 등) | 자유. 단 오류 코드(「오류 형식」)와 권한 확인은 맞춘다 |
| MCP 엔드포인트 | 프로토콜이 따로 있으므로 제외. 인증은 같은 API 토큰과 권한을 쓴다 |

## 3. 경로와 버전

### 3.1 경로

| 경로 | 용도 |
|---|---|
| `/api/v1/orgs`, `/api/v1/orgs/{orgSlug}` | 조직 목록·생성, 조직 하나의 조회·수정·삭제 |
| `/api/v1/orgs/{orgSlug}/{core 리소스}/...` | **core의 조직 리소스.** 예: `/api/v1/orgs/acme/members`, `/api/v1/orgs/acme/audit-events`, `/api/v1/orgs/acme/billing/summary`. 이름 목록은 아래 |
| `/api/v1/me/...` | 현재 사용자(내 조직 목록, 내 세션, 내 패스키) |
| `/api/v1/admin/...` | 셀프호스트 인스턴스 관리자 |
| `/api/auth/*` | 첫 설정, 로그인, 세션, 계정 복구([첫 설정 계약](../guides/setup-contract.md)). core가 고른 주소만 연다(ADR-0011 「`@sillplate/auth`」) |
| `/api/config` | 프론트엔드 공개 설정 (ADR-0004) |
| `/scim/v2/*` | SCIM 2.0 (표준 경로) |
| `/health`, `/ready` | 생존 확인, 준비 확인(DB 연결·마이그레이션 적용 여부, ADR-0005) |
| `/.well-known/*` | 표준 메타데이터 |

- 위 경로는 **core 예약 경로**다. 서비스 라우트는 여기와 겹치면 안 된다. core가 시작할 때 충돌을 검사한다.
- **서비스의 조직 리소스는 `/api/v1/orgs/{orgSlug}/{서비스 리소스}/...`에 둔다.** 예: `/api/v1/orgs/acme/notes`. `{orgSlug}` 아래에서 core가 예약하는 것은 core 리소스 이름뿐이고 나머지 이름은 서비스가 쓴다.
- core 리소스 이름 목록의 정본은 `@sillplate/http`의 `RESERVED_ORG_RESOURCES`(`packages/http/src/reserved.ts`)다. 이름마다 근거 ADR·절이 그 자리에 있다. 목록에 이름을 더하면 그 이름을 쓰던 서비스 라우트가 시작할 때 거부되므로, 계획만 있는 core 기능의 이름까지 미리 넣는다. core의 하위 기능은 새 이름을 만들지 않고 기존 이름 아래에 둔다(청구서는 `billing/` 아래, SCIM 그룹은 `scim/` 아래).
- 충돌 검사는 라우트 패턴의 `{orgSlug}` 자리에 무엇이 오든(파라미터 이름, 고정 slug) 리소스 이름 자리를 본다. 대소문자와 연속한 `/`는 무시하고 비교한다(프레임워크가 그렇게 라우팅하도록 설정될 수 있다). 이름 자리가 파라미터나 와일드카드여서 core 이름과도 맞을 수 있는 패턴(`/api/v1/orgs/:orgSlug/:resource`, `/api/v1/orgs/:orgSlug/*`)과, `{orgSlug}` 자리의 와일드카드·정규식 제약(여러 세그먼트와 맞을 수 있다)은 예약으로 본다. 서비스 리소스 이름 뒤의 와일드카드(`/api/v1/orgs/:orgSlug/notes/*`)는 서비스 것이다.
- 이 규칙의 대가: Hono 어댑터는 미들웨어 경로와 라우트를 구별하지 못해 조직 단위 미들웨어(`/api/v1/orgs/:orgSlug/*`)도 거부한다. 서비스는 조직 확인 미들웨어를 리소스마다 걸어야 하고, 빠뜨린 리소스는 조직 확인 없이 열린다. Fastify는 플러그인 prefix 안의 훅으로 조직 단위에 걸 수 있다.
- **예외:** core를 들이기 전부터 예약 경로를 쓰던 서비스는 그 라우트를 `allowReserved`에 적어 검사에서 뺀다. 이미 있는 로그인이 `/api/auth/*`를 쓰는 경우다. core의 해당 기능(예: `auth`)을 들일 때 옛 라우트와 함께 지운다. 새 라우트에는 쓰지 않는다. core가 지금 답하는 경로(`/health`, `/ready`, `/api/config`)는 예외로 둘 수 없고, 조직 경로는 라우트마다 적어야 한다.
- 조직은 ID 대신 slug로 지정할 수 있다(ADR-0002 「요청 컨텍스트」). API 토큰은 토큰에 묶인 조직과 경로의 조직이 다르면 거부한다.
- 경로의 리소스 이름은 복수형, 소문자, `-` 구분(`audit-events`, `api-keys`).
- saas-guidelines 「`saas` headless 라이브러리」의 결제 API 경로를 `/api/v1/orgs/{orgSlug}/billing/*`로 바꿨다.

### 3.2 버전

- 경로에 메이저 버전(`/api/v1`)을 둔다.
- v1 안에서는 **추가만 허용**한다(필드·엔드포인트·선택 파라미터 추가). 클라이언트는 모르는 필드를 무시해야 한다. ADR-0003 이벤트 규칙과 같다.
- 깨지는 변경은 `/api/v2`로 낸다. v1은 최소 12개월 함께 유지하고, 응답에 `Deprecation`과 `Sunset` 헤더로 종료 일정을 알린다.

## 4. 데이터 표현

| 항목 | 규칙 |
|---|---|
| 형식 | JSON (`application/json`) |
| 필드 이름 | `camelCase` |
| ID | UUIDv7 문자열 |
| 시각 | ISO 8601 UTC, `Z` 붙임 (`2026-12-07T11:00:00Z`) |
| 금액 | `{ "amount": 1200, "currency": "USD" }` — 최소 단위 정수(센트). 실수 금지 |
| 열거값 | 소문자 `snake_case` (`past_due`, `read_only`) |
| 빈 값 | 필드를 빼지 않고 `null` |
| 단일 리소스 응답 | 객체를 그대로 반환 (감싸지 않음) |
| 목록 응답 | `{ "data": [...], "nextCursor": "..." \| null }` (「목록과 페이지네이션」) |

## 5. 오류 형식

**RFC 9457 Problem Details**(`application/problem+json`)를 쓰고, 기계가 읽는 고정 `code`를 붙인다.

```json
{
  "type": "https://docs.<서비스 도메인>/errors/validation_failed",
  "title": "Validation failed",
  "status": 400,
  "code": "validation_failed",
  "detail": "2 fields are invalid.",
  "requestId": "0193b2…",
  "errors": [
    { "path": "email", "code": "invalid_format", "message": "Must be a valid email." },
    { "path": "role", "code": "not_allowed", "message": "Cannot assign a role higher than your own." }
  ]
}
```

- **화면은 `code`로 문구를 정한다**(i18n 키). `title`·`detail`은 사람이 읽는 영어 설명이고, 화면 문구로 쓰지 않는다.
- `code`는 한번 정하면 바꾸지 않는다. 문서에 목록을 공개한다.
- 500 오류에는 내부 정보(스택, SQL)를 넣지 않는다. `requestId`로 운영 로그를 찾는다(ADR-0003 「운영 로그 공통 규칙」).

### 5.1 상태 코드와 공통 `code`

| 상태 | `code` | 경우 |
|---|---|---|
| 400 | `validation_failed` | 입력 검증 실패 (`errors`에 필드별 내용) |
| 401 | `unauthenticated` | 로그인·토큰 없음 또는 만료 |
| 403 | `permission_denied` | 권한 없음 (`authorize()` 실패, ADR-0002) |
| 403 | `token_org_mismatch` | API 토큰의 조직과 경로의 조직이 다름 |
| **402** | `entitlement_required` | 플랜에서 허용하지 않는 기능 (`feature` 포함) |
| **402** | `limit_exceeded` | 한도 초과 (`resource`, `limit`, `usage` 포함) |
| **402** | `billing_read_only` | 결제 실패·체험 종료로 읽기 전용 상태 (`status` 포함) |
| 404 | `not_found` | 없음. **다른 조직의 리소스도 404**로 답한다(존재 여부를 드러내지 않음) |
| 409 | `conflict` | 중복, 상태 충돌 |
| 412 | `precondition_failed` | `If-Match` 불일치 (「동시 수정 방지」) |
| 422 | `idempotency_key_reused` | 같은 멱등 키에 다른 요청 본문 (「멱등 키」) |
| 429 | `rate_limited` | 요청 한도 초과 (`Retry-After` 헤더) |
| 4xx (표에 없는 상태) | `bad_request` | 프레임워크가 거부한 요청(메서드·본문 크기·형식 등). 상태 코드는 그대로 둔다 |
| 500 | `internal_error` | 서버 오류 |
| 503 | `unavailable` | 점검·과부하 |

### 5.2 세부 코드와 사람에게 보일 문구

공통 `code`만으로는 화면이 "노트 없음"과 "백업 없음"을 구별하지 못하고, CLI와 MCP는 코드마다의 문구를 갖지 않는다. 그래서 선택 필드 셋을 둔다.

```json
{
  "type": "about:blank",
  "title": "Not found",
  "status": 404,
  "code": "not_found",
  "reason": "note_not_found",
  "params": { "path": "todo.md" },
  "userMessage": "todo.md 노트가 없습니다.",
  "requestId": "0193b2…"
}
```

| 필드 | 내용 | 읽는 쪽 |
|---|---|---|
| `reason` | 같은 `code`를 더 나누는 고정 이름. 소문자 `snake_case` | 화면이 i18n 키로 쓴다. 모르는 값이면 `code`의 문구로 돌아간다 |
| `params` | `reason`의 문구에 끼워 넣을 값(객체, 필드는 `camelCase`) | 화면 |
| `userMessage` | 사람에게 그대로 보여 줄 현지어 문구 | 자기 문구표가 없는 클라이언트(CLI, MCP). 화면은 쓰지 않는다 |

- `title`과 `detail`은 여전히 개발자가 읽는 영어다. `errors[].message`도 영어다. 현지어는 본문의 `userMessage`와 `errors[].userMessage`에만 싣는다. 이름을 `message`로 하지 않은 것은 `errors[].message`와 언어가 달라 헷갈리기 때문이다.
- 분기는 `code`와 `reason`으로만 한다. `userMessage`의 글자는 언제든 바뀔 수 있다. `reason`은 `code`처럼 한번 정하면 바꾸지 않고 문서에 목록을 공개한다.
- **다른 조직의 리소스와 없는 리소스는 `reason`, `params`, `userMessage`까지 같아야 한다.** 여기서 갈라지면 404로 숨긴 존재 여부가 드러난다. `params`와 `userMessage`에는 요청한 사람이 이미 보낸 값이나 볼 수 있는 값만 넣는다.
- 항목마다 사람에게 보일 문구는 `errors[].userMessage`에 싣는다. 본문의 `userMessage`와 규칙이 같다. Zod 오류를 옮길 때는 채우지 않는다. Zod의 문구가 현지어인지 core가 모른다.
- 500에는 `reason`과 `params`를 넣지 않는다.
- **새로 만드는 오류는 공통 `code` + `reason`을 쓴다.** core를 들이기 전부터 공개한 더 좁은 `code`(예: 409 `slug_taken`)는 클라이언트가 이미 그것으로 갈라지므로 그대로 둘 수 있다. 상태와 뜻은 「상태 코드와 공통 `code`」의 표를 따른다.

### 5.3 DB에 닿지 못한 오류

풀에서 연결을 제때 얻지 못했거나 DB가 재시작하는 중이면 500이 아니라 **503 `unavailable`**이다. 서버가 고장 난 것이 아니라 잠시 뒤 다시 하면 될 일이다. `Retry-After`를 함께 싣는다. `HttpProblem`의 `headers`에 적은 것은 응답 헤더로만 나가고 본문에는 들지 않는다.

- `@sillplate/db`의 `databaseFailure`가 오류를 둘로 가르고, 어댑터의 `mapError`가 503으로 옮긴다. core가 스스로 옮기지는 않는다. 어떤 저장소를 쓰는지는 서비스가 안다.
- **`interrupted`(보낸 뒤 끊김)는 반영됐는지 모른다.** 쓰기를 그냥 다시 보내면 두 번 들어갈 수 있다. 둘을 다르게 답해야 하는 자리는 `reason`으로 가르고, 클라이언트는 멱등 키로 다시 보낸다(「멱등 키」).

### 5.4 권한 거부와 결제 거부를 나눈다

- **403**은 "이 사람은 할 수 없음"(역할 문제) → 화면은 "관리자에게 문의하세요".
- **402**는 "이 조직의 플랜·결제 상태로는 할 수 없음" → 화면은 업그레이드·결제 안내(`saas`의 `LimitReachedDialog` 등).
- 셀프호스트에서는 entitlements가 항상 허용이므로 402가 나오지 않는다.

## 6. 목록과 페이지네이션

- **커서 방식.** 요청 `?limit=50&cursor=...`, 응답 `{ "data": [...], "nextCursor": "..." }`. 마지막 페이지면 `nextCursor: null`.
- `limit` 기본 50, 최대 200.
- 커서는 내용을 알 수 없는 문자열(정렬 키 + ID를 인코딩). 클라이언트가 해석하지 않는다.
- 정렬은 엔드포인트마다 허용 목록으로 제한한다. `?sort=-createdAt`(앞의 `-`는 내림차순).
- 기간 필터는 `?from=…&to=…`(ISO 8601).
- **나눠 주지 않는 목록도 같은 모양이다.** `{ "data": [...], "nextCursor": null }`. 배열만 돌려주거나 `nextCursor`를 빼지 않는다. 클라이언트가 목록을 한 가지 방법으로 읽고, 나중에 나눠 주게 되어도 모양이 바뀌지 않는다.
  - 개수에 상한이 있는 목록(조직의 태그, 저장한 보기)만 나누지 않는다. 계속 쌓이는 목록은 처음부터 나눈다. 나중에 나누기 시작하면 `nextCursor`를 따라가지 않던 클라이언트가 일부만 받고도 모른다.
  - `limit`과 `cursor`를 받지 않는다는 것과 상한을 문서에 적는다.
- 전체 개수는 기본으로 주지 않는다(큰 테이블에서 비쌈). 필요한 엔드포인트만 따로 제공한다.

## 7. 안전한 변경

### 7.1 멱등 키

- 생성·결제처럼 **두 번 실행되면 곤란한 `POST`** 는 `Idempotency-Key` 헤더를 받는다. 예: 결제 세션 생성, 초대 보내기, 웹훅 엔드포인트 생성, API 토큰 생성.
- 같은 키로 다시 오면 처음 응답을 그대로 돌려준다(24시간 보관). 같은 키에 본문이 다르면 422.
- core 미들웨어로 제공한다.

### 7.2 동시 수정 방지

- 조직 설정, 보안 정책, SSO 연결처럼 **여러 관리자가 함께 고치는 설정**은 응답에 `ETag`를 주고, 수정 요청에 `If-Match`를 요구한다. 그사이 다른 사람이 바꿨으면 412.

## 8. 인증·요청 공통

| 항목 | 규칙 |
|---|---|
| 브라우저 | 세션 쿠키(`HttpOnly`, `Secure`, `SameSite=Lax`). 상태를 바꾸는 요청은 Origin 확인(Better Auth CSRF 방어) |
| API 토큰 | `Authorization: Bearer <토큰>` |
| CORS | 기본으로 허용하지 않음(같은 출처). 토큰 API는 서버 간 호출 용도 |
| 요청 ID | `X-Request-Id`를 받으면 그대로, 없으면 생성해서 응답 헤더와 오류 본문에 넣음. W3C `traceparent` 전파. 형식 검증은 ADR-0008 「요청 ID 규칙」 |
| 요청 한도 | 사용자·토큰·IP 단위. `RateLimit-Limit`·`RateLimit-Remaining`·`RateLimit-Reset` 헤더, 초과 시 429 + `Retry-After`. 셀프호스트는 설정으로 조정(ADR-0004) |
| 클라이언트 IP | `TRUST_PROXY`에 적힌 프록시를 거친 요청만 `X-Forwarded-For`를 읽는다. Fastify는 `trustProxy`, Hono와 소켓은 `clientAddress`로 구한다. 둘은 같은 라이브러리로 판정한다. `X-Real-IP`나 헤더의 첫 값을 직접 읽지 않는다. 누구나 꾸밀 수 있다 |
| 시간대 | 서버는 항상 UTC. 화면 표시는 클라이언트가 변환 |

## 9. 문서

- core와 서비스 공개 API는 Zod 스키마에서 **OpenAPI 3.1**을 생성한다(ADR-0001). 생성 도구는 서비스의 백엔드 프레임워크에 맞춘다(Fastify·Hono 어댑터).
- 각 서비스는 `/api/v1/openapi.json`을 제공하고, 문서 사이트(`docs.<서비스 도메인>`)에서 보여 준다.
- 오류 `code` 목록과 `type` URL 문서 페이지를 함께 생성한다.
- CI에서 직전 릴리스의 OpenAPI와 비교해 **깨지는 변경을 자동으로 찾아** 실패시킨다(「버전」의 규칙 강제).

## 10. 영향

- core: 경로 충돌 검사, Problem Details 오류 변환, 커서 페이지네이션 도우미, 멱등 키 미들웨어, ETag 도우미, 요청 ID·요청 한도 미들웨어, OpenAPI 생성·호환성 검사. Fastify·Hono 어댑터 양쪽에 제공.
- `saas`: 서버 API 경로를 `/api/v1/orgs/{orgSlug}/billing/*`로 바꾸고, 결제·한도 거부를 402 + `code`로 반환.
- 서비스: 외부 공개 API를 이 규칙에 맞춘다. 화면 전용 tRPC는 유지하되 오류 `code`를 맞춘다.
- saas-guidelines 「UI 배치」, 「`saas` headless 라이브러리」, 「공통 설계 기준」을 이 문서에 맞게 고쳤다.

## 11. 결정 기록

| # | 항목 | 결정 |
|---|---|---|
| 1 | 적용 범위 | core API와 서비스 외부 공개 API는 필수, 화면 전용 내부 API(tRPC 등)는 자유(오류 `code`만 맞춤) |
| 2 | 경로·버전 | `/api/v1/...`, 조직 리소스는 `/api/v1/orgs/{orgSlug}/...`, core 예약 경로 목록. `{orgSlug}` 아래는 core 리소스 이름(`RESERVED_ORG_RESOURCES`)만 예약하고 나머지는 서비스 것. v1 안에서는 추가만, 깨지는 변경은 v2 + 12개월 병행. 2026-12-11 개정: `/api/v1/orgs` 아래 전체를 core 예약으로 두던 것에서 core 리소스 이름만 예약하는 것으로 바꿨다. 2026-12-25 개정: 예외 없이 거부하던 것에서 core를 들이기 전부터 쓰던 라우트를 `allowReserved`로 뺄 수 있는 것으로 바꿨다 |
| 3 | 오류 형식 | RFC 9457 Problem Details + 고정 `code`, 화면 문구는 `code`로. 2026-12-25 추가: 세부 코드 `reason`·`params`, 문구표가 없는 클라이언트용 현지어 `userMessage`. 2026-12-26 추가: `errors[].userMessage`, DB에 닿지 못한 오류는 503 |
| 4 | 결제·한도 거부 | 402 + `code`(`entitlement_required`, `limit_exceeded`, `billing_read_only`)로 권한 거부 403과 구분 |
| 5 | 페이지네이션 | 커서 방식, `{ data, nextCursor }`, 기본 50·최대 200, 전체 개수 기본 미제공. 2026-12-25 추가: 나눠 주지 않는 목록도 `nextCursor: null`로 같은 모양 |
| 6 | 안전한 변경 | 중복 실행이 곤란한 POST는 `Idempotency-Key`, 공동 수정 설정은 `ETag`/`If-Match` |
