# @sillplate/http

## 0.3.0

### Minor Changes

- 92f048a: - `publicConfig`가 `Promise`를 돌려줄 수 있습니다. 첫 설정이 끝났는지처럼 DB를 읽는 값을 `/api/config`에 실을 때 씁니다. **`createCoreHandlers(...).config()`를 직접 부르던 코드는 `await`를 붙여야 합니다.** `registerCore`, `mountCore`만 쓰면 바꿀 것이 없습니다.
  - `trustsProxy(TRUST_PROXY)`: 바로 앞의 상대가 믿는 프록시인지 가립니다. `X-Forwarded-Proto`를 믿을지 정할 때 씁니다.
  - `@sillplate/http/hono`의 `coreHandler`: 다른 core 패키지가 예약 경로에 다는 핸들러의 표식입니다. 서비스의 라우트에는 쓰지 않습니다.

## 0.2.3

### Patch Changes

- a5a4aad: 설치한 패키지에 `CHANGELOG.md`가 들어 있습니다.

## 0.2.2

### Patch Changes

- ff34bb6: - `clientAddress(TRUST_PROXY)`와 `@sillplate/http/hono`의 `clientIp(c, addressOf)`: Fastify가 아닌 곳(Hono, 소켓)에서 `TRUST_PROXY`로 클라이언트 IP를 구합니다. Fastify의 `request.ip`와 같은 라이브러리로 판정하고, 헤더의 값이 IP가 아니면 소켓 주소를 돌려줍니다. 의존성에 `@fastify/proxy-addr`가 늘었습니다.
  - `HttpProblem`과 `problems.*`에 `headers`를 더했습니다. `Retry-After`를 오류에 실어 보냅니다.
  - `errors[]`의 항목에 `userMessage`(사람에게 보일 현지어)를 더했습니다. Zod 오류를 옮길 때는 채우지 않습니다.
  - `registerCore`, `mountCore`에 `mapError`를 더했습니다. `HttpProblem`이 아닌 오류를 옮깁니다. 주지 않으면 지금과 같습니다.

## 0.2.1

### Patch Changes

- 02a513d: 화면을 함께 내는 앱과 이미 자기 로그인이 있는 앱이 어댑터를 그대로 쓸 수 있고, 오류에 세부 코드와 현지어 문구를 실을 수 있습니다. 0.2.0에서 올릴 때 고칠 것은 없습니다.
  
  - Fastify `registerCore(app, { notFoundHandler: false })`: 404 처리기를 달지 않습니다. 앱이 `setNotFoundHandler`를 직접 답니다. Hono는 전부터 나중에 부른 `app.notFound()`가 이깁니다.
  - `registerCore(app, { allowReserved: ['/api/auth/*'] })`, `checkRoutes(app, { allowReserved: ['/api/auth/*'] })`: core를 들이기 전부터 쓰던 예약 경로를 검사에서 뺍니다. core가 지금 답하는 경로는 뺄 수 없고, 예약 경로가 아닌 항목은 오류입니다.
  - `HttpProblem`과 `problems.*`가 `reason`, `params`, `userMessage`를 받아 오류 본문에 싣습니다. 예: `problems.notFound({ reason: 'note_not_found', params: { path } })`. `problems.conflict('…')`처럼 글자만 넘기는 방법도 그대로입니다.

## 0.2.0

### Minor Changes

- 498b589: 서비스가 조직 리소스 라우트를 `/api/v1/orgs/{orgSlug}/<서비스 리소스>`(예: `/api/v1/orgs/:orgSlug/notes`)에 등록할 수 있습니다. 전에는 `registerCore`(Fastify)와 `checkRoutes`(Hono)가 `/api/v1/orgs` 아래 라우트를 모두 거부했습니다. 이제 core가 예약하는 것은 `/api/v1/orgs`, `/api/v1/orgs/{orgSlug}`, 그리고 그 아래의 core 리소스 이름(`members`, `billing`, `settings` 등)뿐입니다. 이름 목록은 새로 내보내는 `RESERVED_ORG_RESOURCES`에 있고, 조직 경로 접두어는 `ORG_RESOURCES_PREFIX`로 내보냅니다.
  
  `{orgSlug}` 자리는 파라미터 이름(`:orgSlug`, `:slug`)이나 고정 slug(`acme`)와 상관없이 검사합니다. 리소스 이름 자리가 파라미터나 와일드카드인 라우트(`/api/v1/orgs/:orgSlug/:resource`, `/api/v1/orgs/:orgSlug/*`)와 `{orgSlug}` 자리에 와일드카드나 정규식 제약(`:orgSlug{…}`, `:orgSlug(…)`)이 있는 라우트는 core 이름과도 맞을 수 있으므로 거부합니다. Hono에서는 조직 단위 서브앱에 건 미들웨어(`/api/v1/orgs/:orgSlug/*`)도 거부되니 리소스마다 겁니다.
  
  예약 경로 검사는 이제 대소문자와 연속한 `/`를 무시합니다. Fastify `caseSensitive: false`·`ignoreDuplicateSlashes: true`에서 `/API/auth/...`나 `/api/v1/orgs/:s/Members` 같은 패턴이 예약 경로 요청을 받던 빈틈이 막힙니다.
  
  `RESERVED_PATHS`에서 `/api/v1/orgs`가 빠졌습니다. 조직 경로의 예약 여부는 `RESERVED_PATHS`만으로 알 수 없으니 `isReservedPath()`로 확인하세요.

## 0.1.0

### Minor Changes

- dc953b4: 첫 릴리스. 프레임워크 중립 핸들러와 Fastify·Hono 어댑터, 예약 경로 `/health`·`/ready`·`/api/config`, RFC 9457 오류 형식, 요청 ID 처리를 제공합니다.
