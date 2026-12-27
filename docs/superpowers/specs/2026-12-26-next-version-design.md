# 다음 버전 설계: 앱들이 따로 만든 것 가운데 옮길 것

일곱 앱이 `@sillplate/*`(config 0.2.0, db 0.2.0, http 0.2.1, telemetry 0.1.1, testing 0.1.2)를 쓰며 저마다 만든 코드를 조사해, 다음 버전에 넣을 것을 고른 설계다. 2026-12-26 에 쓰고 같은 날 1~9단계를 구현했다. 릴리스는 아직이다. 설계와 달라진 것은 「구현하며 달라진 것」 에 있다.

## 요약

- **넣는 것은 17가지다(코드 16, 문서 1).** 열다섯은 두 앱 이상이 같은 일을 하는 코드를 갖고 있다. 5와 11은 한 앱뿐이지만, 5는 멈춘 사고가 있었고 11은 조용히 틀리는 쪽이 sillplate 라 예외로 넣는다.
- **새 core 마이그레이션은 없다.** 올리고 되돌리는 데 DB 를 건드리지 않는다.
- **깨지는 변경은 둘이고 둘 다 작다.** `TRUST_PROXY` 가 합쳐서 모든 주소가 되는 목록을 거절하는 것, 로그의 오류에서 질의의 값이 빠지는 것.
- 새 패키지를 만들지 않는다. 그래서 주인이 npm 에서 할 일이 없다.
- 0.2.0 으로 나가는 28일, 29일의 배포(ERDD 0.11.0, wirebound 0.3.0, guideline-manage 0.35.0)는 이 버전을 기다리지 않는다.

## 기준과 근거

npm 에 올라간 다섯 패키지의 `dist` 와 SQL 을 `main`(`4de84ce`)의 빌드와 견줬고 모두 같다.

| 앱 | 읽은 브랜치 | 프레임워크, DB 도구 |
| --- | --- | --- |
| mintage-stamp | `main` `3ee07d0` | Hono, Kysely |
| keyring-notes | `main` `f8b3d26` | Hono, 자기 테이블 없음 |
| wirebound | `jang2162/tenant-rls` `931751ff` | Fastify, Kysely |
| ERDD | `jang2162/tenant-rls` `8abe086` | Fastify(tRPC), Drizzle |
| dodok.chat | `jang2162/postgres` `e47c4d05` | Fastify(Socket.IO), Drizzle |
| guideline-manage | `jang2162/saas-0.35` `c56017c` | Hono 껍데기와 자기 라우터, Kysely |
| 비공개 앱 | `main` | Fastify, Kysely |

- 앱마다 `docs/superpowers/specs/2026-12-25-saas-readiness-design.md` 의 「sillplate 에 필요한 것」 과 실제 코드를 함께 봤다. guideline-manage 에는 이 이름의 문서가 없다. `.superpowers/handoff/` 의 보고 넷에도 「sillplate 에 필요한 것」 은 없어 코드와 0.35.0 보고로 판단했다.
- 비공개 앱은 「비공개 앱」 으로 개수에만 넣고 경로와 내용을 적지 않는다.
- 문서의 요구 가운데 기본 조직 상수, `grant_tenant_access`, 모르는 마이그레이션, 404 처리기, 연결 제한, 앱 로그인 함수, `extendFragment`, `reason`·`params`·`userMessage` 는 0.2.0 에 이미 있고 앱들도 쓴다. 아래에 다시 적지 않는다.

고르는 기준: 두 앱 이상이 실제로 쓰면 넣고, 한 앱만 쓰면 미룬다. 다르게 정한 것은 까닭을 적었다.

## 한눈에

| # | 항목 | 앱 수 | 결정 | 패키지 |
| --- | --- | --- | --- | --- |
| 1 | 이름이 바뀐 환경 변수 거절 | 6 | 넣기 | config |
| 2 | 설정 오류의 종류(`code`)와 비밀값의 안전한 규칙 글 | 3 | 넣기 | config |
| 3 | 모르는 변수 경고에서 뺄 이름, `NODE_VERSION` | 5 | 넣기 | config |
| 4 | `cloud` 를 아직 받지 않는 앱 | 6 | 넣기 | config |
| 5 | 배포 전에 합친 compose 설정 검사 | 1 | 넣기(예외) | config, 템플릿 |
| 6 | core 변수의 값 타입 | 7 | 넣기 | config, db, telemetry |
| 7 | 항목마다의 현지어 문구, 응답 헤더 | 3 | 넣기 | http |
| 8 | 클라이언트 주소 구하기, 모든 주소가 되는 목록 거절 | 4 | 넣기 | http, config |
| 9 | DB 에 닿지 못한 오류를 503 으로, 연결 제한의 권장값 | 4 | 넣기 | db, http |
| 10 | 서비스 마이그레이션까지 보는 준비 확인과 전용 연결 | 6 | 넣기 | db |
| 11 | RLS 를 켠 뒤의 데이터 마이그레이션 | 1 | 넣기(예외) | db |
| 12 | 로그의 오류에서 질의의 값 빼기 | 2 | 넣기 | telemetry |
| 13 | 앱 로그인을 만들고 권한 주기, compose 의 `grant` | 7 | 넣기 | db, 템플릿 |
| 14 | 한 프로세스만 쓰게 하는 잠금 둘 | 4 | 넣기 | db |
| 15 | Kysely 가 아닌 도구의 `withTenant`, 격리 수준 | 3 | 넣기 | db |
| 16 | 조직 확인을 빠뜨린 라우트, 정책 없는 테이블 찾기, DB 본뜨기 | 4~7 | 넣기 | testing |
| 17 | 다른 DB 에서 옮겨 오는 서비스의 규칙 | 3 | 넣기 | ADR-0010 |

1~16 은 코드이고 17 은 문서다. 1과 2, 3은 한 함수(`checkConfig`)의 선택지라 함께 만든다. 코디네이터가 모은 열셋과의 대응: 1→7, 2→8, 3→16, 4→14, 5→13, 6→2, 7→17, 8→11, 9→12, 10→10, 11→3, 12→9, 13→1과 5.

## 넣는 것

### 1. 이름이 바뀐 환경 변수 거절

**지금:** 여섯 앱이 옛 이름과 새 이름의 표를 들고 `checkConfig` 의 결과를 고쳐 쓴다. `mintage-stamp:apps/server/src/config.ts`, `wirebound:apps/api/src/config.ts`(`RENAMED`), `dodok.chat:apps/server/src/config-names.ts`, `guideline-manage:server/src/config.ts`, `keyring-notes:server/src/env.ts`, 비공개 앱. `aliases` 를 쓰는 앱은 하나도 없다.

**API:** `checkConfig`, `loadConfig` 의 선택지.

```ts
checkConfig({ core, service, env, renamed: { DATA_DIR: 'NOTES_DATA_DIR' } })
```

- 옛 이름에 값이 있으면 `code: 'renamed'` 의 오류다. 옛 값은 문구에 싣지 않는다. 빈 값은 없는 것으로 본다.
- **새 이름에 같은 글자가 있으면 오류가 아니라 경고다.** 잃는 것이 없는데 멈추면 override 에 남은 한 줄이 서버를 내린다. guideline-manage 가 사고 뒤에 정한 규칙이다(`e92ea46`).
- 옛 이름만 있으면 「새 이름이 필수입니다」 를 함께 내지 않는다. 같은 일을 두 번 시키는 말이다.
- 새 이름이 스키마에 없으면 부를 때 던진다.

**ADR-0004:** 「기존 서비스 변수 이전」 은 옛 이름을 별칭으로 다음 메이저까지 받으라고 한다. 앱들은 이름 하나만 받는다(주인 결정으로 적혀 있다: `mintage-stamp` 설계 문서 「구현하며 달라진 것」). 거절을 기본으로, 별칭을 선택으로 고친다. `aliases` 는 남긴다.

**시험:** 옛 이름만, 둘 다 같은 값, 둘 다 다른 값, 빈 값, 필수 오류가 겹치지 않는 것, 비밀값이 문구에 없는 것.

**지울 코드:** 여섯 앱의 표를 거르는 코드. 표 자체는 남는다. keyring-notes 의 「S3 를 켰을 때만」 처럼 조건이 있는 것은 앱에 남는다.

**깨지는가:** 아니다.

### 2. 설정 오류의 종류와, 비밀값의 안전한 규칙 글

**지금:** `ConfigIssue` 에는 `key` 와 한국어 `message` 뿐이다. 영어로 말하는 두 앱은 환경 변수를 다시 들여다보고 무엇이 틀렸는지 짐작한다(`keyring-notes:server/src/env.ts` 의 `explain`, `guideline-manage:server/src/config.ts` 의 `explain` 과 `RULES`). 비밀값이 틀리면 core 는 「값 형식이 올바르지 않습니다」 만 말해 무엇을 고칠지 알 수 없고, dodok.chat 은 문구를 바꿔 끼운다(`apps/server/src/config.ts` 의 `NO_SECRET_KEYS`). 안전한 문구를 표시하는 방법(`SAFE_MESSAGE`)은 패키지 안에만 있다.

**API**

```ts
type ConfigIssue = { key: string; message: string; code?: ConfigIssueCode }
type ConfigIssueCode = 'required' | 'invalid' | 'file_conflict' | 'file_unreadable' | 'renamed' | 'cloud_unsupported'

NOTES_TOKEN: env(z.string().min(32), { description: '…', secret: true, rule: '32자 이상이어야 합니다.' })
```

- `code` 는 선택이다. 앱들이 `{ key, message }` 를 직접 만들고 있어 필수로 하면 여섯 앱이 컴파일되지 않는다. core 가 만드는 것에는 언제나 있다.
- `rule` 은 스키마에 적는 고정된 글이다. 검증이 만든 글이 아니라 받은 값이 섞일 수 없다. 값이 틀렸을 때 그대로 보인다. 비밀값이 아니어도 쓸 수 있다.
- 다른 언어의 앱은 `code` 와 `key` 로 자기 글을 고른다. sillplate 가 문구를 여러 언어로 갖지는 않는다.

**시험:** 종류마다 `code`, 비밀값의 원문이 어떤 문구에도 없는 것(기존 시험을 `rule` 로 넓힌다).

**지울 코드:** 두 앱의 `explain` 에서 다시 판정하는 부분, dodok.chat 의 바꿔 끼우기.

**깨지는가:** 아니다.

### 3. 모르는 변수 경고에서 뺄 이름

**지금:** `NODE_ENV` 를 선언하면 Node 이미지의 `NODE_VERSION` 이 오타로 나온다(실행해 확인). ERDD 는 `NODE_` 변수를 거르고 넘기며(`apps/server/src/config.ts`), wirebound 는 경고를 그대로 둔다. compose 나 CLI 만 읽는 이름을 빼는 목록은 세 앱이 따로 갖는다: `dodok.chat` 의 `COMPOSE_ONLY`, `keyring-notes` 의 `NOT_OURS`, `guideline-manage` 의 `OTHERS`.

**API:** `checkConfig({ …, ignore: ['POSTGRES_PASSWORD', 'NOTES_HOST_PORT'] })`. `NODE_` 로 시작하는 이름은 core 가 언제나 뺀다. Node 가 스스로 쓰는 앞글자라 서비스의 오타와 구별할 수 없다.

**시험:** `NODE_VERSION` 에 경고가 없고, `ignore` 밖의 오타에는 그대로 있는 것.

**깨지는가:** 아니다. 경고가 줄기만 한다.

### 4. `cloud` 를 아직 받지 않는 앱

**지금:** 여섯 앱이 `DEPLOYMENT_MODE=cloud` 를 거절하는 코드를 갖는다. keyring-notes 만 `cloud` 를 받는다. 조직 기능 없이 `cloud` 로 뜨면 모든 고객의 데이터가 기본 조직 하나에 모인다.

**API:** `checkConfig({ …, selfhostOnly: true })`. `cloud` 면 `code: 'cloud_unsupported'` 의 오류다. 기본은 `false`. 스키마를 다시 선언하지 않아 설명과 공개 표시가 core 의 것 그대로다.

**지울 코드:** 여섯 앱의 재선언이나 추가 검사. **깨지는가:** 아니다.

### 5. 배포 전에 합친 compose 설정 검사

**지금:** `docker compose up` 은 새 컨테이너를 만들며 옛 서버를 먼저 내린다(guideline-manage 의 0.35.0 보고에 직접 쟀다고 적혀 있다). 그래서 `up` 안의 검사는 늦다. 2026-12-25 에 override 파일에 남은 옛 이름으로 지침 서버가 약 3분 멈췄다. guideline-manage 0.35.0 은 `scripts/preflight.sh` 와 `server/src/preflight.ts` 로 막는다.

**넣는 까닭:** 이 검사를 가진 앱은 하나지만, 옛 이름을 거절하는 앱은 여섯이고 모두 override 를 쓰는 compose 로 뜬다. 1을 넣으면서 이것을 미루면 같은 사고를 여섯 앱에 나눠 주게 된다.

**API**

```ts
import { composeEnvironment } from '@sillplate/config'

// `docker compose config --format json` 의 출력에서 서비스 하나의 환경 변수를 꺼낸다.
const { env, unread } = composeEnvironment(text, 'app')
checkConfig({ core, service, env, renamed, skip: unread })
```

- compose 가 `$$` 로 적은 `$` 를 되돌린다. `_FILE` 로 받는 값은 컨테이너 안에만 있어 읽지 못하므로 `unread` 에 이름을 담고, `skip` 은 그 변수의 검증을 건너뛰고 경고로 알린다.
- 기준 앱의 CLI 에 `config check --compose <서비스>` 를 더한다. 표준 입력으로 받는다.
- 템플릿에 `preflight.sh` 와 프로필 `check` 의 서비스를 더한다. **합친 설정에는 비밀값이 있어 파이프로만 넘기고 파일이나 인자로 두지 않는다.**

```sh
config="$(docker compose "$@" config --format json)"
printf '%s' "$config" | docker compose "$@" run --rm --build --no-deps -T check
```

**담지 않는 것:** DB 비밀번호, 볼륨, 데이터 폴더의 검사. 앱마다 다르다. guideline-manage 는 그 부분을 남긴다.

**시험:** 고정된 JSON 으로 단위 시험. 템플릿은 override 에 옛 이름을 넣고, 도는 앱의 컨테이너 ID 와 시작 시각이 검사 앞뒤로 같은 것을 본다.

**깨지는가:** 아니다.

### 6. core 변수의 값 타입

**지금:** `coreBase` 등이 `ConfigFragment` 로 선언돼 값의 타입이 지워진다. 일곱 앱이 모두 `PUBLIC_URL: string` 같은 모양을 다시 적고 단언하며, 두 앱은 `omit` 을 쓰려고 `coreBase` 까지 단언한다(`mintage-stamp`, `guideline-manage` 의 `config.ts`). core 의 타입이 바뀌어도 앱의 컴파일이 잡지 못한다.

**API:** 조각의 타입 지우기를 걷고 값의 타입을 내보낸다: `CoreBaseValues`, `EncryptionValues`(config), `DbValues`(db), `TelemetryValues`(telemetry). `extendFragment` 는 받은 조각의 타입을 그대로 돌려준다. `loadConfig` 의 반환 타입은 바꾸지 않는다.

```ts
type Values = z.output<typeof service> & CoreBaseValues & DbValues
```

**시험:** 타입 시험. 지금 앱들이 쓰는 모양(`omit`, `pick`, `ConfigFragment[]`, 기존의 단언)이 그대로 컴파일되는지 표본으로 본다.

**깨지는가:** 런타임은 아니다. 타입이 좁아지므로 컴파일은 구현할 때 일곱 앱에서 확인한다(「단계」 의 마지막 확인).

### 7. 항목마다의 현지어 문구와 응답 헤더

**지금:** `errors[].message` 는 영어로 정해져 있어, 항목의 한국어를 확장 필드에 따로 싣는다. mintage-stamp(`apps/server/src/http/shape.ts`)와 wirebound(`apps/api/src/http/problem.ts`)는 `issues`, 비공개 앱은 또 다른 이름이다. 셋의 이름이 달라 클라이언트가 한 가지로 읽지 못한다. `Retry-After` 는 ADR-0006 이 429 에 요구하지만 `HttpProblem` 에 실을 자리가 없어 mintage-stamp, wirebound, guideline-manage 가 손으로 붙인다.

**API**

```ts
type FieldError = { path: string; code: string; message: string; userMessage?: string }

throw new HttpProblem({ status: 429, code: 'rate_limited', title: 'Too many requests', headers: { 'Retry-After': '60' } })
```

- `errors[].userMessage` 의 규칙은 본문의 `userMessage` 와 같다: 사람에게 그대로 보이는 현지어, 분기에 쓰지 않음, 요청한 사람이 볼 수 있는 값만.
- Zod 오류를 옮길 때는 채우지 않는다. Zod 의 문구가 현지어인지 core 가 모른다.
- `headers` 는 어댑터가 응답에 싣고 본문에는 넣지 않는다. `Content-Type` 과 `X-Request-Id` 는 덮지 못한다. `ProblemExtra` 에도 있어 `problems.unavailable({ headers })` 로 쓴다.

**시험:** 두 어댑터의 공통 사례(`adapter-cases.ts`)에 더한다.

**지울 코드:** 확장 필드 셋. wirebound 의 `issues` 는 노드와 심각도도 담아 그 부분은 남는다. **클라이언트가 이미 읽는 이름이므로 앱은 다음 메이저까지 둘 다 싣는다.**

**깨지는가:** 아니다.

### 8. 클라이언트 주소 구하기

**지금:** `TRUST_PROXY` 의 목록을 읽는 것은 Fastify 뿐이다. Hono 를 쓰는 mintage-stamp(`routes/session.ts` 의 `clientIp`)와 guideline-manage(`server/src/http.js` 의 `clientIp`)는 core 의 변수를 빼고 켜고 끄는 자기 변수를 둔다. dodok.chat 은 Fastify 를 거치지 않는 소켓 때문에 같은 판정을 만들었다(`apps/server/src/http/client-address.ts`). core 는 항목마다만 봐서 `0.0.0.0/1,128.0.0.0/1` 을 받는다(실행해 확인). wirebound 와 dodok.chat 이 이것을 막으려고 변수를 다시 선언한다.

**API**

```ts
import { clientAddress } from '@sillplate/http'
import { clientIp } from '@sillplate/http/hono'

const addressOf = clientAddress(config.TRUST_PROXY) // undefined 면 아무도 믿지 않는다
addressOf({ remoteAddress: socket.remoteAddress, headers }) // 소켓, Socket.IO, node:http
clientIp(c, addressOf) // Hono(@hono/node-server)
```

- 판정은 Fastify 5 가 쓰는 `@fastify/proxy-addr`(`^5.1.3`)로 한다. 직접 만들면 두 프레임워크의 답이 갈릴 수 있고, 틀리면 요청 한도를 피하는 길이 된다. `ipaddr.js` 까지 의존성이 둘 는다.
- 헤더의 값이 IP 가 아니면 소켓 주소를 돌려준다. 아무 글자나 한도의 열쇠가 되지 않게 한다.
- 소켓 주소를 알 수 없으면(시험의 `app.request`) `undefined` 다. 부르는 쪽이 정한다.
- `TRUST_PROXY` 의 검증은 목록을 합쳐 IPv4 전체나 IPv6 전체가 되면 거절한다. `loopback` 같은 이름은 계속 받는다. ERDD 가 기본값으로 쓴다.

**시험:** 같은 요청 표를 Fastify 의 `request.ip` 와 `clientAddress` 에 넣어 답이 같은지 견준다. 여러 단의 프록시, 꾸민 헤더, IPv4-mapped, IP 가 아닌 값.

**지울 코드:** dodok.chat 의 `client-address.ts` 대부분, wirebound 의 `TRUST_PROXY` 재선언, 두 Hono 앱의 `clientIp`. 대역 이름을 받지 않는 dodok.chat 의 규칙은 앱에 남는다.

**깨지는가:** 합쳐서 모든 주소가 되는 목록을 쓰던 설치는 뜨지 않는다. 그런 앱은 찾지 못했다. Hono 앱이 자기 변수를 `TRUST_PROXY` 로 바꾸는 것은 앱의 이름 변경이고 의무가 아니다.

### 9. DB 에 닿지 못한 오류

**지금:** 풀에서 연결을 제때 못 얻으면 core 는 500 을 낸다. 연결 제한은 네 앱이 5초, ERDD 와 dodok.chat 이 15초다(`apps/server/src/db/client.ts`, `db/pg.ts`). ERDD 는 5초에서 기다리면 될 요청이 500 이 됐다고 적었다. guideline-manage(`server/src/pg/client.ts` 의 `isUnavailable`)와 wirebound(`apps/api/src/db/connection-loss.ts`)는 오류를 갈라 503 으로 낸다.

**문제가 둘이다.** 제한이 짧은 것과, 기다리면 될 일을 서버 고장으로 답하는 것이다. 숫자만 늘리면 뒤의 것이 남는다.

**API**

```ts
import { databaseFailure } from '@sillplate/db'

databaseFailure(err) // 'unavailable' | 'interrupted' | null

await registerCore(app, {
  …,
  mapError: (err) => (databaseFailure(err) ? problems.unavailable({ reason: 'database_unavailable', headers: { 'Retry-After': '5' } }) : undefined),
})
```

- `unavailable`: 연결을 얻지 못했다. 아무것도 보내지 않았다. `interrupted`: 보낸 뒤 연결이 끊겼다. **반영됐는지 모른다.** 둘을 합치면 앱이 쓰기를 그냥 다시 보내 두 번 넣게 된다. 원인(`cause`)도 따라가며 본다. Drizzle 이 오류를 감싼다.
- `mapError` 는 두 어댑터의 선택지다. `HttpProblem` 이 아닌 오류를 옮길 기회를 한 번 준다. 5xx 로 옮긴 것도 로그에 남긴다.
- **`createDb` 의 기본은 지금처럼 제한 없음이다.** 시작 가이드의 권장값을 5초에서 15초로 바꾼다. 화면의 요청 제한보다 길면 의미가 없으므로 그 관계도 적는다.
- COMMIT 의 답만 잃은 경우를 가르는 wirebound 의 코드는 풀을 감싸야 해서 옮기지 않는다.

**시험:** 풀이 가득 찬 경우, 서버가 없는 경우, 질의 도중 끊긴 경우, 제약 위반은 `null`. `startStallingProxy` 를 쓴다.

**지울 코드:** guideline-manage 의 `isUnavailable`. **깨지는가:** 아니다. `mapError` 를 주지 않으면 지금과 같다.

### 10. 서비스 마이그레이션까지 보는 준비 확인

**지금:** `dbReadiness` 는 core 만 본다. ERDD(`apps/server/src/server.ts` 의 `readiness`)와 mintage-stamp(`app.ts`, `pg/migrate.ts` 의 `schemaPending`)가 서비스의 것까지 보는 검사를 따로 만들었다. 요청의 풀이 가득 차도 답하려고 `/ready` 전용 연결을 만드는 앱은 다섯이다(mintage-stamp, keyring-notes, wirebound, guideline-manage, 비공개 앱).

**API**

```ts
const probe = createProbeDb(config)
readiness: dbReadiness(probe.pool, [coreDbSource], { service })
```

- `service` 를 주면 `migrations` 검사가 `service.pending()` 까지 더한다. 이름은 `migrations` 하나 그대로다. **`/ready` 는 몇 초마다 불리므로 가벼운 `pending` 을 줘야 한다.** 파일을 훑는 앱(mintage-stamp)은 스키마만 세는 것을 따로 준다.
- `createProbeDb` 는 연결 2개, 연결 1초, 질의 1.5초의 풀이다. `/ready` 의 2초 안에 답이 난다. **서버 쪽 제한(`statement_timeout`)을 쓰지 않고 클라이언트가 끊는다.** 접속할 때 보내는 값이라 받지 않는 풀러 뒤에서 `/ready` 가 늘 503 이 된다(wirebound 설계 문서 3단계). 끊긴 연결은 요청의 풀이 알리므로 여기서는 조용하다.

**시험:** 서비스의 것이 남으면 503, 요청 풀이 가득 차도 200, 멈춘 서버에서 2초 안에 503.

**지울 코드:** 다섯 앱의 전용 풀, 두 앱의 검사. **깨지는가:** 아니다.

### 11. RLS 를 켠 뒤의 데이터 마이그레이션

**지금:** `single` 모드에서는 테이블의 주인도 정책을 따른다. RLS 를 켠 뒤의 `UPDATE` 는 **오류 없이 0행을 고치고** 마이그레이션은 성공으로 끝난다. 0.2.0 을 낸 뒤 표본 서비스에서 재현했다. wirebound 는 `withAllOrgs` 를 만들었다(`apps/api/src/db/migrations/all-orgs.ts`).

**넣는 까닭:** 만든 앱은 하나지만 조용히 틀리는 쪽은 sillplate 의 설계다. 앱이 스스로 알아채기 어렵다.

**API**

```ts
import { withAllOrgs } from '@sillplate/db'

async up(db) {
  await withAllOrgs(db, (trx) => sql`UPDATE public.note SET body = trim(body)`.execute(trx))
}
```

- 이미 열린 트랜잭션 안에서 돈다. `withSystem` 은 새 트랜잭션을 열어 마이그레이션 안에서 쓸 수 없다. 열린 트랜잭션이 아니면 던진다.
- `roles` 는 `app_system` 으로, `single` 은 `app.system` 으로 바꾸고 끝나면 앞의 값으로 되돌린다. 앞에서 던지면 트랜잭션이 되돌아가므로 따로 풀지 않는다.
- 스키마를 바꾸는 문장은 밖에서 한다. `app_system` 은 테이블의 주인이 아니다.
- SQL 파일로 마이그레이션하는 앱(Drizzle)에는 ADR-0010 에 같은 일을 하는 문장을 적는다. 함수로 만들면 core 마이그레이션이 생기는데, 지금 필요한 앱이 없다.
- 이름을 `withSystem` 과 다르게 두는 것은 요청 처리 코드에서 쓰지 말라는 뜻이다.

**시험:** 두 모드에서 모든 조직의 행이 고쳐지고, 끝난 뒤 역할과 설정이 앞과 같은 것. 감싸지 않으면 `single` 에서 0행인 것도 시험으로 남긴다.

**깨지는가:** 아니다.

### 12. 로그의 오류에서 질의의 값 빼기

**지금:** pino 의 기본 직렬화는 오류 객체의 속성을 모두 싣는다. PostgreSQL 오류의 `detail` 은 `Key (email)=(…)` 처럼 행의 값을 담는다(`createLogger` 로 실행해 확인). Drizzle 의 오류는 매개변수를 `message` 에 담는다. ERDD(`apps/server/src/log.ts` 의 `safeError`)와 dodok.chat(`apps/server/src/logger.ts` 의 `withoutValues`)이 따로 막았다. ADR-0003 의 「로그에 고객 데이터 본문을 남기지 않는다」 는 규칙을 core 의 로거가 지키지 못하는 자리다.

**API**

```ts
createLogger({ level, format, name, errorValues: 'omit' }) // 기본. 'keep' 이면 지금과 같다
import { safeError } from '@sillplate/telemetry/error' // pino 를 불러오지 않는다. CLI 의 출력에 쓴다
```

- 남기는 것: 이름, SQLSTATE, 제약·테이블·열의 이름, `$1` 이 든 SQL, 스택의 `at …` 줄, 같은 규칙을 거친 `cause`.
- 빼는 것: `detail`, `where`, 매개변수, 그리고 `message` 가운데 값이 섞이는 것(SQLSTATE 22·23 부류, Drizzle 의 질의 오류, `JSON.parse` 의 `SyntaxError`). 그 밖의 `message` 는 남는다.
- `err`, `error`, `cause` 자리에 모두 건다. 지금은 `err` 밖의 자리에서 이름과 문구가 사라진다(실행해 확인. mintage-stamp 설계 문서 13번).
- **기본을 `omit` 으로 둔다.** 선택으로 두면 켜지 않은 앱에서 값이 남고, 남은 것을 아는 때는 사고 뒤다.
- 토큰이 든 URL 을 가리는 것(wirebound, dodok.chat)은 앱마다 모양이 달라 옮기지 않는다. 두 앱은 자기 직렬화를 계속 쓴다.

**시험:** 진짜 PostgreSQL 오류와 Drizzle 모양의 오류에서 값이 줄 어디에도 없는 것, 원인을 찾을 이름이 남는 것.

**깨지는가:** 로그의 모양이 바뀐다. `err.detail` 로 거르던 로그 수집 규칙이 있으면 `errorValues: 'keep'` 을 주거나 규칙을 고친다. 저장소에서는 그런 규칙을 찾지 못했다.

### 13. 앱 로그인을 만들고 권한 주기

**지금:** 일곱 앱이 모두 `grant-app-login` 명령을 갖는다. 하는 일이 거의 같다: 로그인이 없으면 만들고, 비밀번호를 맞추고, `core.grant_app_login` 을 부르고, 기록 테이블과 로그인 테이블의 권한을 준다. compose 의 `grant` 서비스도 일곱이 같은 자리(`migrate` 다음, `app` 앞)에 있다. wirebound 는 모두에게 열려 있지 않은 `public` 스키마의 `USAGE` 까지 준다.

**API**

```ts
await grantAppLogin({
  pool,
  login: 'notes_app',
  password, // 주면 없는 로그인을 만들고 비밀번호를 맞춘다. 안 주면 로그인은 건드리지 않는다
  grants: [
    { tables: ['public.kysely_migration'], privileges: ['SELECT'] },
    { tables: ['public.users', 'public.sessions'], privileges: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] },
  ],
})
```

- 트랜잭션 하나다. RLS 를 우회하는 로그인이면 `core.grant_app_login` 이 거절하고 비밀번호도 되돌아간다.
- `grants` 에 나온 스키마의 `USAGE` 를 로그인에, `public` 의 `USAGE` 를 `app_user`·`app_system` 에도 준다.
- **`org_id` 가 있는 테이블을 `grants` 에 적으면 거절한다.** 주면 `withTenant` 를 빠뜨린 쿼리가 드러나지 않는다. ERDD 의 `members` 처럼 조직을 정하기 전에 읽는 테이블은 `{ …, beforeOrg: true }` 로 뜻을 적어야 한다.
- 비밀번호를 줄지는 CLI 가 정한다. 규칙은 「`DATABASE_URL` 에 비밀번호가 없을 때만 `PGPASSWORD`」 다. 로그인마다 비밀번호가 따로인 설치를 건드리지 않는다(wirebound, dodok.chat).

**템플릿:** `postgres → migrate → grant → app`. **비밀번호 변수는 `POSTGRES_PASSWORD` 하나다(주인 결정).** `SERVICE_APP_DB_USER` 와 `SERVICE_APP_DB_PASSWORD` 를 없애고 `app` 이 처음부터 앱 로그인으로 뜬다. 앱들이 함께 찾은 것도 넣는다.

- 헬스체크는 `pg_isready -h 127.0.0.1`. 빼면 초기화 중의 임시 서버를 보고 준비됐다고 답한다.
- DB 의 네트워크 별칭. 프록시의 네트워크에 다른 프로젝트의 `postgres` 가 있으면 그쪽에 붙을 수 있다.
- `app` 에 `networks: [default]`. 없으면 override 가 프록시 네트워크만 적었을 때 DB 를 잃는다.
- 저장소에서 빌드하는 앱은 `migrate` 하나만 `build` 를 갖는다는 주석.

기준 앱의 CLI 에도 `grant-app-login` 을 넣고, `compose.external-db.yaml` 은 그대로 둔다.

**시험:** 새 로그인, 있는 로그인의 비밀번호 바꾸기, 두 번 부르기, 우회하는 로그인, 조직 테이블 거절, 이미 있는 볼륨에서 템플릿 올리기.

**지울 코드:** 일곱 앱의 `grantAppLogin` 본문. 테이블 목록만 남는다.

**깨지는가:** npm 패키지는 아니다. 템플릿은 복사해 쓰는 것이라 이미 복사한 앱에 영향이 없다.

### 14. 한 프로세스만 쓰게 하는 잠금

**지금:** 두 종류가 두 앱씩 있다.

| 종류 | 앱 | 지금의 방법 |
| --- | --- | --- |
| 폴더 | `keyring-notes:server/src/orgLock.ts`, 비공개 앱 | `node:sqlite` 의 `BEGIN EXCLUSIVE`. 프로세스가 죽으면 풀린다 |
| 서버(DB) | `mintage-stamp:apps/server/src/server-lock.ts`, `dodok.chat:apps/server/src/db/server-lock.ts` | 연결 하나를 쥔 advisory lock. 끊기면 다시 잡는다 |

**API:** 서브패스 `@sillplate/db/lock`. 쓰지 않는 앱이 `node:sqlite` 를 불러오지 않게 나눈다.

```ts
const unlock = await lockDirectory(dir, { waitMs: 5_000 }) // 못 잡으면 DirectoryLockedError

const lock = await acquireServerLock(pool, { key: 'notes:serve', waitMs: 60_000, onLost, onRegained, onTaken })
lock.held // 연결이 끊긴 동안 false. 새 작업을 꺼내지 않는 데 쓴다
await lock.release()
```

- `lockDirectory` 는 폴더 안에 `.lock` 파일을 둔다. 파일 이름은 `file` 로 바꾼다. **옛 버전과 이름이 다르면 두 서버가 서로를 모르므로** 앱은 쓰던 이름을 준다. 잠금을 받지 않는 파일 시스템이면 `LockUnsupportedError` 이고, 그래도 뜰지는 앱이 정한다(keyring-notes 는 경고하고 뜬다).
- `acquireServerLock` 의 `key` 는 숫자나 글자다. 숫자는 그대로, 글자는 `hashtextextended(key, 0)` 이다. 두 앱이 지금 쓰는 값을 그대로 줄 수 있어, 옛 버전과 새 버전이 서로를 알아본다.
- `onLost` 는 연결을 잃은 때, `onRegained` 는 다시 잡은 때, `onTaken` 은 그사이 다른 서버가 잡은 때다. mintage-stamp 는 앞의 둘을, dodok.chat 은 마지막을 쓴다.
- 풀의 연결 하나를 늘 쥔다. 풀 크기가 2보다 작으면 던진다.
- 여러 대로 늘리는 방법이 아니다. ADR-0010 「조직 폴더는 한 프로세스만 쓴다」 의 구현이다.

**시험:** 자식 프로세스로 잠금을 겹치고, 죽여서 풀리는지 본다. 서버 잠금은 `pg_terminate_backend` 로 끊어 다시 잡기와 빼앗기기를 본다.

**깨지는가:** 아니다.

### 15. Kysely 가 아닌 도구의 `withTenant`, 격리 수준

**지금:** Drizzle 을 쓰는 ERDD(`apps/server/src/tenant.ts`)와 dodok.chat(`apps/server/src/db/tenant-tx.ts`)이 pg 연결 하나를 가짜 Kysely 풀로 감싸 `withTenant` 에 넣는다. COMMIT 이 실패한 연결을 버리는 처리까지 똑같이 베꼈다. ERDD 는 여러 테이블을 한 시점으로 읽으려고 연결의 기본 격리 수준을 잠깐 바꾸고, wirebound 는 그 길이 없어 문장 하나로 읽는다.

**API**

```ts
await withTenantClient(pool, orgId, (client) => work(drizzle(client, { schema })), mode, { isolationLevel: 'repeatable read' })
await withSystemClient(pool, (client) => …, mode)
await withTenant(db, orgId, work, mode, { isolationLevel: 'repeatable read' })
```

- `client` 는 `pg.PoolClient` 다. 트랜잭션의 시작과 끝은 core 가 맡는다. COMMIT 이나 ROLLBACK 이 실패하면 그 연결을 풀에 돌려주지 않는다.
- 역할, `app.org_id`, 우회 확인은 `withTenant` 와 같은 코드를 쓴다. 두 벌로 갈라지면 격리가 갈라진다.
- 격리 수준은 `BEGIN` 에 싣는다. 뒤에서 바꾸면 이미 질의를 하나 한 뒤라 PostgreSQL 이 거절한다.
- `drizzle(client).transaction()` 은 안에서 `BEGIN`·`COMMIT` 을 보내 바깥 트랜잭션을 끝낸다. core 가 막을 수 없어 가이드에 적는다. ERDD 처럼 앱의 타입에서 `transaction` 을 뺀다.
- drizzle-orm 에 의존하지 않는다.

**시험:** 0.2.0 의 격리 시험을 두 함수에 함께 돌린다. COMMIT 도중 끊긴 연결이 풀에 없는 것, 격리 수준. `tests/compat` 에 Drizzle 로 한 벌.

**지울 코드:** 두 앱의 가짜 풀 약 60줄씩. dodok.chat 의 여닫는 모양은 `withTenantClient` 위에 남는다.

**깨지는가:** 아니다. `withTenant` 의 새 인자는 선택이다.

### 16. 격리 시험 도구

**지금**

- **라우트:** mintage-stamp(`apps/server/test/orgs.test.ts` 의 `unguarded`), keyring-notes(`server/test/v1.test.ts`), dodok.chat(`apps/server/test/orgs.test.ts`), guideline-manage(`server/test/orgs.test.js`)가 등록된 조직 라우트를 모두 불러 「로그인 없으면 401, 다른 조직이면 404」 를 본다.
- **테이블:** 일곱 앱이 모두 「`org_id` 가 있는데 정책이 없는 테이블」 을 찾는 질의를 갖는다. 모양은 조금씩 다르다.
- **DB:** mintage-stamp(`apps/server/test/pg.ts`)와 dodok.chat(`apps/server/test/helpers/pg.ts`)이 마이그레이션한 DB 를 `TEMPLATE` 으로 본떠 시험마다 쓴다.

**API**

```ts
const routes = recordRoutes(app) // Fastify. 라우트를 등록하기 전에 부른다
const routes = routesOf(app) // Hono. app.routes 에서 미들웨어를 뺀다

expect(
  await findUnguardedOrgRoutes({
    routes,
    request: ({ method, path, signedIn }) => …, // { status, body } 를 돌려준다
    fill: { noteId: '…' }, // 남는 자리는 UUID 로 채운다
    public: ['GET /api/v1/orgs/:orgSlug/files'], // 로그인 없이 여는 것
  }),
).toEqual([])

expect(await findUnprotectedTables(pool, { withoutOrg: ['users', 'sessions'] })).toEqual([])

const url = await createTestDatabase(server.url, { template: 'notes_migrated' })
```

- 라우트가 하나도 없으면 던진다. 모으지 못했는데 통과하는 것을 막는다.
- 라우트마다 셋을 본다: 로그인하지 않고 두 slug 로 401, 로그인하고 다른 slug 로 404 `not_found`. 500 은 통과가 아니다. 다른 조직의 404 본문이 라우트마다 같은지도 본다(`requestId` 는 뺀다).
- `findUnprotectedTables` 는 `org_id` 가 있는데 RLS, `FORCE`, `tenant_isolation` 가운데 하나라도 없는 테이블과, `org_id` 가 없는데 목록에 없는 테이블을 낸다. 뒤의 것이 있어야 `org_id` 를 빠뜨린 새 테이블을 찾는다. ERDD 의 멤버 테이블처럼 `org_id` 가 있지만 RLS 를 걸지 않는 것은 `exempt` 로 적는다.
- `testing` 은 프레임워크에 의존하지 않는다. 필요한 모양만 구조로 받는다.

**시험:** 일부러 확인을 빠뜨린 라우트와 정책 없는 테이블을 찾는지. 두 프레임워크로.

**지울 코드:** 네 앱의 라우트 순회, 일곱 앱의 질의, 두 앱의 본뜨기.

**깨지는가:** 아니다.

### 17. 다른 DB 에서 옮겨 오는 서비스(ADR-0010 보충)

**지금:** mintage-stamp(`apps/server/src/sqlite-import/`), dodok.chat(`apps/server/src/sqlite-import/`), guideline-manage(`server/src/sqlite-file/`)가 SQLite 에서 옮겼다. ADR-0010 은 PostgreSQL 에 이미 있는 테이블만 다룬다. 옮기는 코드는 앱의 스키마를 따라 달라 패키지로 만들지 않는다. 셋이 같게 정한 것을 규칙으로 적는다.

- 테이블이 새것이면 릴리스를 나누지 않는다. 첫 마이그레이션에서 `org_id NOT NULL` 과 `core.enable_tenant_rls` 까지 한다. `core.grant_tenant_access` 는 쓰지 않는다.
- 옮기기는 `migrate` 가 스키마 다음에 한다. 옮기지 않은 것도 서비스의 `pending` 에 세어, 그 전에는 서버가 뜨지 않게 한다.
- 모두 한 트랜잭션에 담고, 넣은 뒤 원본과 견준 다음 커밋한다. 하나라도 다르면 PostgreSQL 이 빈 채로 남는다.
- 원본을 고치거나 지우지 않는다. 옮긴 원본의 해시를 DB 에 적고, 옮긴 뒤 원본이 바뀌었으면(옛 서버로 되돌려 쓴 것) 서버가 멈추고 사람이 고르게 한다.
- 원본만 읽는 검사 명령을 둔다. PostgreSQL 을 준비하기 전에 돌릴 수 있어야 한다.
- 옮긴 적이 있는데 DB 가 비었으면 새 서버로 뜨지 않고 멈춘다. DB 볼륨을 잃은 것이다.

ADR-0010 에는 11의 규칙(RLS 뒤의 데이터 마이그레이션)도 함께 적는다.

## 넣지 않는 것

### 미루기

| 항목 | 앱 | 까닭 |
| --- | --- | --- |
| **다음 minor:** `grantAppLogin` 이 권한을 준 뒤 확인해 던지기 | - | `public` 이 모두에게 닫혀 있고, 부른 로그인이 `USAGE` 를 남에게 줄 권한 없이 갖고만 있으면 PostgreSQL 은 경고만 한다. 오류 없이 끝나는데 앱 로그인은 `permission denied for schema public` 이 된다(PostgreSQL 16 에서 재현). `has_schema_privilege` 로 보고 던진다. 지금 성공으로 끝나던 배포가 멈출 수 있어 patch 로 넣지 않는다 |
| **다음 minor:** `findUnprotectedTables` 가 `org_id` 의 `NOT NULL` 도 보기 | - | 비어 있는 행은 어느 조직에도 보이지 않는다. 새지는 않지만 잃어버린 데이터가 된다. 앱의 시험이 새로 떨어질 수 있어 patch 로 넣지 않는다 |
| Kysely `Migrator` 를 `ServiceMigrator` 로 잇는 함수 | 4 | 열 줄 안팎이고 가이드에 있다. 네 앱 가운데 셋이 앞뒤에 파일 옮기기나 순서 검사를 붙여 그대로 지울 수 없다 |
| Drizzle 의 `ServiceMigrator` | 2(ERDD, dodok.chat) | drizzle-orm 의 기록 형식에 묶인다. 1.0 이 나온 뒤에 본다. 두 앱의 「앞선 파일을 건너뛰면 멈춘다」 는 검사는 가이드에 적는다 |
| 마이그레이션 전 백업을 뜨는 compose 서비스 | 3 | 뜨는 조건, 남길 개수, 함께 뜰 파일이 앱마다 다르다. 템플릿의 주석으로 자리만 알린다 |
| 커서로 나눠 주는 목록 도우미 | 2 이상 | ADR-0006 이 core 의 일로 정했지만 정렬 열쇠와 커서의 모양을 먼저 정해야 한다. 따로 설계한다 |
| 옛 주소에 `Deprecation` 을 붙이는 도우미 | 6 | 앱의 1.0.0 에서 지울 코드다. 넣으면 지울 수 없는 공개 API 가 남는다 |
| RLS 아래의 글자 검색 | 1(dodok.chat) | 한 앱 |
| `LOG_LEVEL=silent` | 1(wirebound) | 한 앱. 다시 선언하면 된다 |
| 열린 트랜잭션에서 도는 시험용 `withTenant` | 1(wirebound) | 한 앱. 16의 본뜨기가 다른 길이 된다 |
| `HTTPException` 을 옮기는 함수 내보내기 | 1(mintage-stamp) | 9의 `mapError` 로 처리기를 통째로 바꿀 까닭이 준다. 그 뒤에 다시 본다 |
| tRPC 의 오류 자리, 502·504·507 의 공통 `code` | 1씩 | 한 앱. ERDD 의 `error.data.problem` 이 다음 앱의 본보기다 |
| 조직이 이미 여럿인 서비스, 모든 조직이 읽는 공용 행 | 1(ERDD) | 한 앱. 둘째 앱이 생기면 ERDD 의 방법을 ADR-0010 에 옮긴다 |
| `FOR SHARE` 에 필요한 열 하나의 `UPDATE` | 1(wirebound) | 한 앱 |
| 셀프호스트의 PostgreSQL 메이저 업그레이드 안내 | 1(keyring-notes) | 계정이 DB 에 들어오는 core `auth` 와 함께 |

### 안 넣기

| 항목 | 까닭 |
| --- | --- |
| `Tenant.run` 껍데기 | 일곱 앱에 있지만 세 줄이고, 앱의 DB 타입과 파일 저장소를 함께 묶는 자리라 모양이 다르다 |
| Hono 의 조직 리소스 도우미 | slug 로 조직을 찾는 일이 core 의 조직 기능이다. 이번 범위가 아니다. 빠뜨린 것은 16이 찾는다 |
| 토큰에서 조직 찾기, 소유자가 여럿인 조직, 여러 조직에 닿는 토큰, 작업 큐의 공평함, `authorizeChannel` | 인증, 조직, 권한, 작업 큐의 구현이다. 이번 범위가 아니다 |
| 오류 문구의 여러 언어 | 2의 `code` 로 앱이 고른다 |

## 버전

규칙은 저장소의 것이다: 깨지는 변경은 minor, 나머지는 patch.

| 패키지 | 지금 | 제안 | 까닭 |
| --- | --- | --- | --- |
| `@sillplate/config` | 0.2.0 | **0.3.0** | `TRUST_PROXY` 의 목록 거절 |
| `@sillplate/telemetry` | 0.1.1 | **0.2.0** | 로그의 오류에서 값이 빠짐 |
| `@sillplate/db` | 0.2.0 | 0.2.1 | 더하기만 |
| `@sillplate/http` | 0.2.1 | 0.2.2 | 더하기만 |
| `@sillplate/testing` | 0.1.2 | 0.1.3 | 더하기만 |

- `db` 와 `telemetry` 는 config `^0.3.0` 을 요구하게 된다. 다섯을 함께 올리지 않으면 config 가 두 벌이 되어 비밀값 가림이 빠진다. CHANGELOG 의 맨 앞에 적는다.
- `db` 는 기능이 많이 늘지만 규칙대로 patch 다.

### 깨지는 변경과 앱이 할 일

| 변경 | 할 일 |
| --- | --- |
| `TRUST_PROXY` 가 합쳐서 모든 주소면 거절 | 모든 앱: `config check` 로 확인. wirebound, dodok.chat 은 이미 같은 규칙이라 바뀌는 것이 없다. mintage-stamp, guideline-manage 는 이 변수를 쓰지 않는다 |
| 로그의 `err` 에서 `detail` 과 값이 든 문구가 빠짐 | `createLogger` 를 쓰는 앱: 로그 규칙이 `err.detail` 을 보는지 확인. keyring-notes, wirebound, dodok.chat 은 이 로거를 쓰지 않는다 |

나머지는 앱이 고치지 않아도 지금처럼 돈다. 앱의 코드를 지우는 것은 앱마다 따로 할 수 있다.

## 구현 단계

단계마다 `pnpm fmt:check`, `lint`, `typecheck`, `test`, `build` 를 통과하고 changeset 과 함께 커밋한다. Docker 가 필요한 단계는 표시했다.

| 단계 | 항목 | 검증 | Docker |
| --- | --- | --- | --- |
| 1. 설정 | 1, 2, 3, 4, 6, 8의 검증 | 단위 시험, 타입 표본, `pnpm gen` 에 뜻밖의 차이가 없는 것 | 없음 |
| 2. HTTP | 7, 8, 9의 `mapError` | 두 어댑터의 공통 사례, Fastify 와 답 견주기 | 없음 |
| 3. DB | 9, 10, 11, 13의 함수, 15 | 두 모드의 격리 시험, 멈춘 서버, 끊긴 연결 | 필요 |
| 4. 잠금 | 14 | 자식 프로세스, 끊긴 연결 | 필요 |
| 5. 로그 | 12 | 진짜 PostgreSQL 오류의 값이 없는 것 | 필요 |
| 6. 시험 도구 | 16 | 일부러 빠뜨린 것을 찾는 것 | 필요 |
| 7. 템플릿과 기준 앱 | 5, 13 | `scripts/smoke.sh`, 이미 있는 볼륨에서 올리기, override 의 옛 이름을 도는 앱을 두고 찾기 | 필요 |
| 8. 문서 | 17, ADR-0004·0005·0006·0008·0010 개정, 시작 가이드 | 가이드의 코드 조각을 빈 폴더에서 돌리기 | 필요 |
| 9. 앱에서 확인 | 전체 | 릴리스 전에 tarball 을 일곱 앱의 임시 워크트리에 넣어 **앱을 고치지 않고** 타입 검사와 시험 | 필요 |

- 1과 2는 서로 독립이고 3~6은 1 뒤에 온다. 7은 3 뒤다.
- 9가 이 버전의 관문이다. 고치지 않은 앱 하나라도 컴파일이나 시험이 실패하면 깨지는 변경 표에 적거나 설계를 고친다.
- 항목을 줄여야 하면 14, 16의 본뜨기, 6의 순서로 뺀다. 나머지와 얽혀 있지 않다.

## 앱이 올리는 순서

**이 버전은 ERDD 0.11.0, wirebound 0.3.0, guideline-manage 0.35.0 의 배포(12월 28일, 29일)가 끝나고 확인된 뒤에 낸다.** 세 앱은 정확한 버전(`0.2.0`)을 적고 잠금 파일을 써서 새 버전이 나와도 바뀌지 않는다. 그래도 순서를 지키는 것은, 배포에 문제가 생겼을 때 의심할 것을 하나 줄이기 위해서다.

1. **mintage-stamp.** Hono 와 Kysely 를 쓰고 넣는 것을 가장 많이 쓴다. 여기서 어긋난 것을 고친다.
2. **dodok.chat, ERDD.** Drizzle 쪽(15)을 확인한다.
3. **wirebound, guideline-manage.** 자기 코드가 더 엄격한 부분이 있어 지울 것과 남길 것을 가린다.
4. **keyring-notes, 비공개 앱.** 쓰는 것이 적다.

앱마다 두 커밋으로 나눈다. 먼저 버전만 올려 시험하고, 다음에 자기 코드를 지운다. 섞으면 고장이 어느 쪽 것인지 알 수 없다. 새 core 마이그레이션이 없으므로 되돌릴 때는 앱의 이미지만 앞 버전으로 바꾼다.

## 구현하며 달라진 것

공개 API 의 이름과 깨지는 변경 둘은 설계와 같다. 아래는 작은 차이다.

- **1(`renamed`):** 새 이름이 시크릿이면 옛 이름의 `_FILE` 도 저절로 함께 본다. 옛 이름이 아직 스키마에 있으면 표가 틀린 것이라 던진다.
- **4(`selfhostOnly`):** 거절한 `cloud` 에서는 `cloud` 에서만 필수인 변수를 함께 요구하지 않는다.
- **12(로그):** 문구 없이 오류만 남기면 pino 가 `err.message` 를 `msg` 로 쓴다. 직렬화만 바꾸면 값이 그 자리로 샌다. `msg` 와 `%s` 자리도 막았다. SQL 안의 글자 값도 가린다.
- **13(`grantAppLogin`):** 열 단위의 권한은 받지 않는다. dodok.chat 처럼 열 하나의 `UPDATE` 만 주는 앱은 그 `GRANT` 를 이어서 직접 부른다.
- **14(잠금):** 못 잡았을 때의 오류 이름은 `ServerLockedError` 다. 폴더 잠금은 SQLite 의 기다리기를 쓰지 않는다. 그동안 이벤트 루프가 멈춘다.
- **16(시험 도구):** `findUnguardedOrgRoutes` 에 `orgSlug` 선택지를 더했다. `public`, `withoutOrg`, `exempt` 에 적은 것이 실제로 없으면 알린다. Hono 의 `app.all` 은 미들웨어와 구별할 수 없어 빠진다.
- **2(`rule`):** 값이 아예 없을 때의 문구는 바꾸지 않는다. dodok.chat 의 `NO_SECRET_KEYS` 는 `code === 'required'` 로 고르는 코드로 줄어들 뿐 없어지지 않는다.

9단계는 일곱 앱에서 앱을 고치지 않고 타입 검사와 시험이 모두 통과했다. 위의 추정 가운데 `env_file` 의 값이 합친 설정에 들어오는 것도 확인했다.

## 확인한 것과 추정한 것

**확인했다**

- npm 과 `main` 의 `dist`, SQL 이 같은 것.
- 표의 앱 코드. 위의 브랜치에서 `git show` 와 `git grep` 으로 읽었다.
- 실행해 본 것: `NODE_VERSION` 경고, `0.0.0.0/1,128.0.0.0/1` 이 통과하는 것, `createLogger` 가 `err.detail` 을 싣고 `error` 자리에서는 이름과 문구를 잃는 것, Kysely 가 격리 수준을 `start transaction` 에 싣는 것.
- `single` 모드의 0행 `UPDATE`. 0.2.0 을 낸 뒤 표본 서비스로 재현했다.
- `@fastify/proxy-addr` 5.1.3 이 지금 설치된 Fastify 5 의 의존성인 것. npm 의 최신은 6.0.0 이다.

**앱의 문서나 보고를 믿은 것**

- `docker compose up` 이 옛 컨테이너를 먼저 내리는 것과, 따로 돌린 검사가 도는 서버를 건드리지 않는 것(guideline-manage 0.35.0 보고).
- 연결 제한 5초에서 난 500(ERDD 설계 문서). 풀러 뒤에서 `/ready` 가 503 이 되는 것(wirebound 설계 문서).

**추정이다. 구현할 때 확인한다**

- 조각의 타입을 좁혀도 일곱 앱이 고치지 않고 컴파일되는 것(9단계).
- `docker compose config --format json` 이 `env_file` 의 값까지 `environment` 에 합치는 것. dodok.chat 이 `env_file` 을 쓴다.
- `node:sqlite` 의 잠금이 앱들이 쓰는 볼륨 종류에서 모두 되는 것. 네트워크 드라이브에서는 안 될 수 있다.
- `@hono/node-server` 밖의 실행 환경에서 소켓 주소를 얻는 것. 지원하지 않는다고 적을 생각이다.
- mintage-stamp 와 dodok.chat 의 서버 잠금을 하나로 합쳤을 때 두 앱의 시험이 그대로 통과하는 것.
