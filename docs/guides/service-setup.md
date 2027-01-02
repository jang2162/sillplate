# 서비스 시작 가이드

npm에 배포된 `@sillplate/*` 패키지로 새 SaaS 서비스 저장소를 처음부터 세우는 순서를 설명합니다. 빈 디렉터리에서 시작해 설정 검증, 텔레메트리, DB 마이그레이션, HTTP 서버, 테스트, 컨테이너 이미지까지 이어 붙입니다.

대상 독자는 sillplate를 처음 도입하는 서비스 개발자입니다. 코드 조각은 기준 앱(`examples/reference-app/`)을 줄이고, 기준 앱에 없는 서비스 마이그레이션 훅을 더한 것입니다. 예시 서비스 이름은 `notes`입니다.

> [!NOTE]
> 이 문서의 설계 규칙 요약과 `docs/adr/`의 ADR이 다르면 ADR이 우선합니다.

## 전제

| 항목 | 요구 사항 | 근거 |
| --- | --- | --- |
| Node.js | 24 이상 | 모든 패키지의 `engines.node`가 `>=24` |
| 모듈 형식 | ESM만. 서비스 `package.json`에 `"type": "module"`을 둡니다 | 모든 패키지가 `"type": "module"`이고 `exports`가 ESM 파일만 가리킴 |
| 패키지 매니저 | pnpm | 기준 앱과 sillplate 저장소가 pnpm을 씀 |
| PostgreSQL | 16 이상 | ADR-0001 「결정」, `@sillplate/db` README |
| Docker | 로컬 PostgreSQL, Testcontainers 테스트, 이미지 빌드에 필요 | `@sillplate/testing`이 Testcontainers를 씀 |

## core가 고정하는 것과 서비스가 정하는 것

서비스 코드를 쓰기 전에 무엇을 바꿔도 되는지 구분하세요.

| core가 고정함 (서비스가 바꾸지 않음) | 서비스가 정함 |
| --- | --- |
| PostgreSQL 스키마 `core`, 기록 테이블 `core.schema_migrations`, 함수 `core.enable_tenant_rls()` | 서비스 이름과 CLI 이름(이 문서는 `notes`) |
| DB 역할 `app_owner`, `app_user`, `app_system`과 DB 모드 `roles`·`single` | 서비스 고유 환경 변수(`<서비스>_` 접두어, 예: `NOTES_GREETING`) |
| core 공통 환경 변수 이름(`PUBLIC_URL`, `DATABASE_URL`, `PORT` 등) | 웹 프레임워크(Fastify 또는 Hono), DB 접근 도구 |
| 예약 경로 `/health`, `/ready`, `/api/config`, `/api/v1/me`, `/api/v1/admin`, `/api/auth`, `/scim/v2`, `/.well-known`과 조직 경로 중 core 몫(`/api/v1/orgs`, `/api/v1/orgs/{orgSlug}`, 그 아래 core 리소스 이름) | 서비스 테이블(`public` 스키마)과 서비스 라우트. 조직 리소스는 `/api/v1/orgs/{orgSlug}/<서비스 리소스>`에 둡니다(아래 「HTTP 서버」) |
| 마이그레이션 잠금 키, 요청 ID 규칙 | 포트 값(`PORT`, 기본 `3000`). 배포 템플릿은 컨테이너 포트 `3000`을 가정합니다 |

## 프로젝트 만들기

빈 디렉터리에 `package.json`을 만드세요.

```json
{
  "name": "notes",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "engines": {
    "node": ">=24"
  },
  "scripts": {
    "build": "tsc",
    "typecheck": "tsc --noEmit && tsc -p tsconfig.test.json",
    "test": "vitest run",
    "start": "node --import ./dist/instrument.js ./dist/cli.js",
    "gen": "node scripts/gen-env.ts"
  }
}
```

`tsconfig.json`을 만드세요. 소스는 `.ts` 확장자로 서로 import하고, 빌드가 `.js`로 바꿉니다(`rewriteRelativeImportExtensions`).

```json
{
  "compilerOptions": {
    "strict": true,
    "module": "nodenext",
    "target": "es2024",
    "verbatimModuleSyntax": true,
    "erasableSyntaxOnly": true,
    "rewriteRelativeImportExtensions": true,
    "outDir": "dist",
    "rootDir": "src",
    "types": ["node"]
  },
  "include": ["src"]
}
```

테스트와 스크립트까지 타입 검사하는 `tsconfig.test.json`을 만드세요.

```json
{
  "extends": "./tsconfig.json",
  "compilerOptions": {
    "noEmit": true,
    "rootDir": "."
  },
  "include": ["src", "test", "scripts"]
}
```

> [!WARNING]
> `customConditions`나 `node --conditions`에 `@sillplate/source`를 넣지 마세요. 배포본에 없는 `src/*.ts`로 해석되어 `ERR_MODULE_NOT_FOUND`가 납니다(ADR-0009 「배포물」).

## 패키지 설치

런타임 의존성을 설치하세요.

```bash
pnpm add @sillplate/config @sillplate/db @sillplate/http @sillplate/telemetry fastify kysely zod
```

개발 의존성을 설치하세요.

```bash
pnpm add -D @sillplate/testing typescript @types/node@24 vitest
```

| 패키지 | 넣는 곳 | 이유 |
| --- | --- | --- |
| `@sillplate/config`, `@sillplate/db`, `@sillplate/http`, `@sillplate/telemetry` | `dependencies` | 실행 중에 씀 |
| `fastify` (또는 `hono`) | `dependencies` | `@sillplate/http`의 선택 peer dependency. 쓰는 프레임워크 하나만 설치합니다 |
| `zod` | `dependencies` | 서비스 설정 조각을 Zod 4로 씀. `@sillplate/config`의 범위(`^4.6.7`) 안이어야 합니다 |
| `kysely` | `dependencies` | 서비스 마이그레이션 예시가 씀. `@sillplate/db`의 범위(`^0.29.9`) 안이어야 합니다 |
| `@sillplate/testing` | `devDependencies` | Testcontainers PostgreSQL 도우미 |
| `pg`, `@types/pg` | 직접 넣지 않아도 됨 | `@sillplate/db`와 `@sillplate/testing`(0.1.1부터)이 둘 다 `dependencies`로 가져옴 |

pnpm 10은 설치할 때 `Ignored build scripts`(`protobufjs`, `ssh2`, `cpu-features`) 경고를 냅니다. 이 문서의 단계는 이 스크립트를 승인하지 않아도 동작합니다.

> [!WARNING]
> `@sillplate/*` 패키지는 하나만 올리지 말고 모두 함께 최신으로 올리세요. 버전 번호는 패키지마다 따로 오르므로 서로 달라도 됩니다. `@sillplate/db`와 `@sillplate/telemetry`는 `@sillplate/config`에 의존합니다. 하나만 올려 `@sillplate/config`가 두 벌 설치되면 설정 메타데이터 레지스트리도 두 벌이 됩니다. 그러면 core 조각의 시크릿 가림과 공개 설정이 조용히 빠질 수 있습니다. `pnpm why @sillplate/config`로 한 벌인지 확인하세요.

## 설정

`src/config.ts`에서 core 설정 조각과 서비스 고유 조각을 합칩니다. 서비스 고유 변수는 `<서비스>_` 접두어를 씁니다(ADR-0004 「환경 변수 이름 규칙」).

```ts
import { checkConfig, ConfigError, coreBase, encryptionConfig, env, mergeFragments } from '@sillplate/config'
import type { CheckResult, ConfigFragment, CoreBaseValues, EncryptionValues } from '@sillplate/config'
import { dbConfig } from '@sillplate/db'
import type { DbValues } from '@sillplate/db'
import { telemetryConfig } from '@sillplate/telemetry/config'
import type { TelemetryValues } from '@sillplate/telemetry/config'
import { z } from 'zod'

export const coreFragments: ConfigFragment[] = [coreBase, encryptionConfig, dbConfig, telemetryConfig]

export const serviceConfig = z.object({
  NOTES_GREETING: env(z.string().default('hello'), { description: '인사말', public: 'greeting' }),
})

export const schema: ConfigFragment = mergeFragments(coreFragments, serviceConfig)

export type AppConfig = z.output<typeof serviceConfig> & CoreBaseValues & EncryptionValues & DbValues & TelemetryValues

/** 서버가 뜰 때와 배포 전 검사가 같은 규칙을 쓴다. `skip`은 배포 전 검사가 읽지 못하는 변수다. */
export function checkAppConfig(source: Record<string, string | undefined>, skip: string[] = []): CheckResult<typeof serviceConfig> {
  // selfhostOnly: 조직 기능이 생기기 전에 cloud로 뜨면 모든 고객의 데이터가 기본 조직 하나에 모인다.
  return checkConfig({ core: coreFragments, service: serviceConfig, env: source, skip, selfhostOnly: true })
}

/** 검증에 실패하면 모든 오류를 담은 `ConfigError`를 던진다. */
export function readConfig(source: Record<string, string | undefined>, onWarning?: (message: string) => void): AppConfig {
  const result = checkAppConfig(source)
  for (const warning of result.warnings) onWarning?.(warning)
  if (!result.ok) throw new ConfigError(result.issues)
  // 결과의 타입은 서비스 조각만 안다. coreFragments에 넣은 조각과 AppConfig의 타입을 함께 고친다.
  return result.values as AppConfig
}
```

- 서비스 변수는 `serviceConfig`에만 더하면 타입까지 따라옵니다. core 조각을 더하거나 빼면 `AppConfig`의 타입도 함께 고치세요.
- `env(schema, meta)`는 `.default()`·`.optional()`을 모두 붙인 뒤 마지막에 감쌉니다. 먼저 감싸면 메타데이터가 사라집니다(ADR-0008 「설정 메타데이터」).
- 시크릿은 `secret: true`로 선언합니다. 그러면 `<변수>_FILE`로도 받고 `config check` 출력에서 가려집니다. 값이 틀려도 core는 받은 값을 보이지 않으므로, 무엇을 고칠지는 `rule`에 적으세요: `env(z.string().min(32), { description: '…', secret: true, rule: '32자 이상이어야 합니다.' })`.
- 오류마다 `code`(`required`, `invalid`, `renamed` 등)가 있습니다. 한국어가 아닌 언어로 보이려면 `code`와 `key`로 자기 문구를 고르세요.
- 알려진 접두어로 시작하는데 스키마에 없는 변수는 오타로 경고합니다. compose만 읽는 `NOTES_HOST_PORT` 같은 이름은 `checkConfig`의 `ignore`에 적으세요.
- `public`에 적은 키만 `GET /api/config`로 나갑니다.
- `TRUST_PROXY`는 쉼표 목록이고, 시작할 때 항목마다 검사합니다. 모든 주소를 믿는 `/0`과 `true`, 합쳐서 모든 주소가 되는 목록, 홉 수는 거절합니다. `PUBLIC_URL`이 `https`인데 비어 있으면 경고합니다.
- 앱 코드는 `process.env`를 직접 읽지 않고 `readConfig`가 돌려준 값만 씁니다(ADR-0004 「검증」).

core 공통 변수의 목록과 기본값은 [core 공통 설정](configuration.md)에 있습니다.

### 이름이 바뀐 변수와 셀프호스트 기본값

변수의 이름을 바꿨으면 옛 이름을 `renamed`에 적으세요. 옛 이름에 값이 남아 있으면 새 이름을 알리고 시작하지 않습니다. 새 이름에 같은 값이 있으면 경고만 합니다(ADR-0004 「옛 이름은 거절한다」).

```ts
checkConfig({ core: coreFragments, service: serviceConfig, env: source, renamed: { NOTES_PUBLIC_URL: 'PUBLIC_URL' } })
```

- 새 이름이 시크릿이면 옛 이름의 `_FILE`도 함께 봅니다.
- 서버가 멈추는 규칙이므로 배포하기 전에 `preflight.sh`로 찾게 하세요(아래 「배포 템플릿」).
- 새 이름 없이 없앤 변수는 `retired`에 이름과 대신 할 일을 적습니다. 값이 남아 있어도 뜨고, 값을 보이지 않는 경고를 남깁니다(ADR-0004 「없어진 이름은 경고만 한다」).
- 한 번에 바꾸게 할 수 없으면 `renamed` 대신 `extendFragment`의 `aliases`로 옛 이름을 받을 수 있습니다. 경고를 남기고 새 이름이 이깁니다.

이미 배포한 서비스는 `extendFragment`로 셀프호스트의 기본값을 지킬 수 있습니다(ADR-0004 「서비스가 core 변수를 넓히는 법」). 새 서비스는 쓰지 않습니다.

```ts
import { coreBase, encryptionConfig, extendFragment } from '@sillplate/config'

export const LOCAL_PUBLIC_URL = 'http://localhost:3000'

const base = extendFragment(coreBase, {
  PUBLIC_URL: { selfhostDefault: LOCAL_PUBLIC_URL },
  HOST: { selfhostDefault: '127.0.0.1' },
})
export const coreFragments: ConfigFragment[] = [base, encryptionConfig, dbConfig, telemetryConfig]
```

- `selfhostDefault`는 환경 변수에 적는 글자 그대로 줍니다(`'8787'`, `'true'`). `DEPLOYMENT_MODE=cloud`에서는 쓰이지 않으므로 `PUBLIC_URL`이 없으면 시작하지 않습니다.
- 사용자가 직접 정했을 때만 켜는 기능(호스트 제한, `Secure` 쿠키)은 값이 `LOCAL_PUBLIC_URL`과 다른지로 판단하세요.
- `HOST`의 기본값을 `127.0.0.1`로 바꿨으면 이미지에는 `ENV HOST=0.0.0.0`을 넣으세요. 넣지 않으면 컨테이너 밖에서 접속할 수 없습니다.

## 텔레메트리 진입점

`src/instrument.ts`는 앱의 다른 모듈보다 먼저 실행되는 진입점입니다. 실행 명령에 `node --import ./dist/instrument.js`를 붙여 띄웁니다.

먼저 실행해야 하는 이유는 OpenTelemetry 자동 계측이 모듈을 불러오는 순간에 훅을 걸기 때문입니다. `pg`, `http`, pino 같은 계측 대상이 훅보다 먼저 로드되면 그 모듈의 트레이스가 빠집니다. 그래서 이 파일은 pino를 불러오지 않는 `@sillplate/telemetry/config`와 `@sillplate/telemetry/otel`만 씁니다. 루트 `@sillplate/telemetry`는 pino를 불러오므로 여기서 쓰지 않습니다(ADR-0008 「텔레메트리 시작과 OpenTelemetry 버전」).

```ts
import { readFileSync } from 'node:fs'
import { checkConfig } from '@sillplate/config'
import { telemetryConfig } from '@sillplate/telemetry/config'
import { startTelemetry } from '@sillplate/telemetry/otel'

// 텔레메트리 변수만 읽는다. 값이 틀리면 텔레메트리 없이 넘어가고, 오류 보고는 cli의 전체 설정 검증이 한다.
const result = checkConfig({ core: [telemetryConfig] })
const values = result.ok ? (result.values as { OTEL_EXPORTER_OTLP_ENDPOINT?: string; OTEL_SERVICE_NAME?: string }) : {}
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { name: string; version: string }

export const telemetry = await startTelemetry({
  serviceName: values.OTEL_SERVICE_NAME ?? pkg.name,
  serviceVersion: pkg.version,
  endpoint: values.OTEL_EXPORTER_OTLP_ENDPOINT,
})
```

`OTEL_EXPORTER_OTLP_ENDPOINT`가 비어 있으면 `startTelemetry`는 아무것도 로드하지 않고, `shutdown()`만 있는 객체를 돌려줍니다.

## HTTP 서버

`src/server.ts`에서 Fastify 앱을 만들고 core 라우트(`/health`, `/ready`, `/api/config`)를 붙입니다.

```ts
import { publicConfig } from '@sillplate/config'
import { coreDbSource, databaseFailure, dbReadiness } from '@sillplate/db'
import type { DbHandle, ServiceMigrator } from '@sillplate/db'
import { problems } from '@sillplate/http'
import { fastifyRequestIdOptions, registerCore } from '@sillplate/http/fastify'
import type { createLogger } from '@sillplate/telemetry'
import Fastify from 'fastify'
import type { FastifyBaseLogger, FastifyInstance } from 'fastify'
import { schema } from './config.ts'
import type { AppConfig } from './config.ts'

export type ServerDeps = {
  config: AppConfig
  /** `/ready`만 쓰는 풀(`createProbeDb`). 요청의 풀이 가득 차도 답한다. */
  probe: DbHandle['pool']
  service: ServiceMigrator
  logger: ReturnType<typeof createLogger>
}

export async function buildServer(deps: ServerDeps): Promise<FastifyInstance> {
  const { config, probe, service } = deps
  // pino Logger 타입 그대로는 registerCore가 받는 FastifyInstance와 맞지 않는다.
  const logger: FastifyBaseLogger = deps.logger
  // 요청 ID 옵션을 펼쳐 넣어야 로그의 reqId와 응답의 X-Request-Id가 같다(ADR-0008 「요청 ID 규칙」).
  const app = Fastify({
    ...fastifyRequestIdOptions,
    loggerInstance: logger,
    ...(config.TRUST_PROXY ? { trustProxy: config.TRUST_PROXY } : {}),
  })
  // 서비스 라우트보다 먼저 등록해야 예약 경로 충돌 검사가 서비스 라우트에 걸린다.
  await registerCore(app, {
    publicConfig: () => publicConfig(config, schema),
    readiness: dbReadiness(probe, [coreDbSource], { service }),
    // DB에 닿지 못한 것은 잠시 뒤 다시 하면 될 일이라 500이 아니라 503으로 답한다.
    mapError: (err) =>
      databaseFailure(err) ? problems.unavailable({ reason: 'database_unavailable', headers: { 'Retry-After': '5' } }) : undefined,
  })
  app.get('/api/v1/hello', async () => ({ message: config.NOTES_GREETING }))
  return app
}
```

- (Fastify) `registerCore`는 서비스 라우트보다 먼저 부릅니다. 그 뒤에 등록하는 라우트가 예약 경로와 겹치면 등록할 때 오류가 납니다.
- 오류 응답은 RFC 9457 형식(`application/problem+json`)으로 바뀝니다. 서비스 라우트에서는 `@sillplate/http`의 `problems.notFound()` 같은 도우미나 `HttpProblem`을 던지세요. Zod 검증 오류는 `400 validation_failed`가 됩니다.
- 화면이 같은 `code`를 더 나눠야 하면 `reason`과 `params`를, 문구표가 없는 CLI·MCP에 보일 현지어는 `userMessage`를 더하세요([ADR-0006](../adr/0006-api-and-errors.md) 「세부 코드와 사람에게 보일 문구」).

  ```ts
  throw problems.notFound({ reason: 'note_not_found', params: { path }, userMessage: `${path} 노트가 없습니다.` })
  ```

- 화면(SPA)을 같은 서버에서 내면 404 처리기를 직접 답니다. Fastify는 `registerCore(app, { …, notFoundHandler: false })`로 core의 처리기를 끄고, Hono는 `mountCore` 뒤에 `app.notFound(…)`를 부르면 나중 것이 이깁니다. API 경로에서는 처리기 안에서 `problems.notFound()`를 던지면 core의 오류 형식으로 나갑니다.

  ```ts
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/')) throw problems.notFound()
    return reply.type('text/html').send(indexHtml)
  })
  ```

- 이미 있는 로그인이 `/api/auth/*`를 쓰고 아직 `@sillplate/auth`를 들이지 않았으면 `allowReserved`로 검사에서 빼세요. Fastify는 `registerCore(app, { …, allowReserved: ['/api/auth/*'] })`, Hono는 `checkRoutes(app, { allowReserved: ['/api/auth/*'] })`입니다. `@sillplate/auth`를 들일 때 지웁니다. 새 라우트에는 쓰지 않습니다.
- 입력 항목마다 사람에게 보일 문구는 `errors[].userMessage`에 싣습니다. `Retry-After` 같은 응답 헤더는 `headers`에 적습니다.

  ```ts
  throw new HttpProblem({ status: 429, code: 'rate_limited', title: 'Too many requests', headers: { 'Retry-After': '60' } })
  ```

- `dbReadiness`에 `service`를 주면 `/ready`가 서비스의 남은 마이그레이션까지 봅니다. 몇 초마다 불리므로 `pending`이 가벼워야 합니다.
- `databaseFailure`는 연결을 얻지 못했으면 `'unavailable'`, 보낸 뒤 끊겼으면 `'interrupted'`, DB가 답한 오류면 `null`입니다. **`'interrupted'`는 반영됐는지 모릅니다.** 쓰기를 그냥 다시 보내면 두 번 들어갈 수 있습니다. S3처럼 다른 서버에 닿지 못한 오류도 모양이 같으므로 그런 오류는 부르는 자리에서 먼저 옮기세요.
- 요청 한도와 감사에 쓸 클라이언트 IP는 Fastify에서 `request.ip`입니다. Hono와 소켓에서는 `clientAddress`로 구하세요. 헤더를 직접 읽으면 누구나 IP를 꾸밀 수 있습니다.

  ```ts
  import { clientAddress } from '@sillplate/http'
  import { clientIp } from '@sillplate/http/hono'

  const addressOf = clientAddress(config.TRUST_PROXY)
  app.post('/api/v1/session', (c) => login(clientIp(c, addressOf)))
  // Fastify를 거치지 않는 소켓
  addressOf({ remoteAddress: socket.remoteAddress, headers: request.headers })
  ```

  `clientIp`는 `@hono/node-server`에서만 소켓 주소를 얻습니다. 없으면 `undefined`입니다.
- Hono는 `@sillplate/http/hono`의 `mountCore(app, …)`로 core 라우트를 붙입니다. Hono는 등록할 때 검사하지 않으므로, 서비스 라우트를 모두 붙인 뒤 `checkRoutes(app)`를 불러 예약 경로 충돌을 검사하세요.
- 조직 리소스 라우트는 `/api/v1/orgs/:orgSlug/<서비스 리소스>`에 둡니다(예: `/api/v1/orgs/:orgSlug/notes`). `@sillplate/http` 0.2.0부터 허용됩니다. 0.1.0은 `/api/v1/orgs` 아래 전체를 거부합니다.
  - core 리소스 이름(`members`, `billing`, `settings` 등)은 쓸 수 없습니다. 전체 목록은 `@sillplate/http`가 내보내는 `RESERVED_ORG_RESOURCES`입니다. 이름은 [ADR-0006](../adr/0006-api-and-errors.md) 「경로」 규칙대로 복수형·소문자·`-` 구분으로 짓습니다.
  - `{orgSlug}` 자리의 파라미터 이름은 무엇이든 되고, 고정 slug(`/api/v1/orgs/acme/members`)도 똑같이 검사합니다. 대소문자와 연속한 `/`는 무시하고 비교하므로 `/api/v1/orgs/:orgSlug/Members`도 거부됩니다.
  - `{orgSlug}` 자리에 정규식 제약(Hono `:orgSlug{…}`, Fastify `:orgSlug(…)`)을 걸면 거부됩니다. Hono의 정규식은 `/`와도 맞아 core 리소스 경로를 가로챌 수 있기 때문입니다. slug 형식은 핸들러에서 검증하세요.
  - 리소스 이름 자리를 파라미터나 와일드카드로 두는 라우트(`/api/v1/orgs/:orgSlug/:resource`, `/api/v1/orgs/:orgSlug/*`)는 core 이름과도 맞으므로 거부됩니다. Hono에서 조직 리소스용 미들웨어는 `/api/v1/orgs/:orgSlug/notes/*`처럼 서비스 리소스 이름 아래에 겁니다. `checkRoutes`는 미들웨어 경로도 검사합니다.
  - (Hono) 조직 단위 서브앱(`app.route('/api/v1/orgs/:orgSlug', org)`)에 `org.use(…)`나 `org.use('*', …)`를 걸면 `/api/v1/orgs/:orgSlug/*`로 합쳐져 거부됩니다. `basePath('/api/v1/orgs/:orgSlug')`에 건 미들웨어도 같습니다. 리소스마다 서브앱을 만들고 그 안에서 미들웨어를 겁니다(`notes.use(requireOrg)`, `org.route('/notes', notes)`).
  - (Hono) 그래서 조직 확인 미들웨어를 리소스마다 걸어야 하고, **하나를 빠뜨리면 그 리소스는 조직 확인 없이 열립니다.** 아래 「격리가 빠진 곳 찾기」의 시험을 두세요.
  - (Fastify) 이 제약이 없습니다. 플러그인 prefix `/api/v1/orgs/:orgSlug` 안에서 `addHook('preHandler', …)`로 조직 확인을 걸면 그 플러그인의 모든 리소스에 한 번에 적용됩니다. 훅은 라우트가 아니라 검사 대상이 아닙니다.

## 로그인

사람의 로그인, 첫 설정, 계정 복구는 `@sillplate/auth`가 맡습니다. 서버는 처음 뜰 때 로그에 한 번 쓰는 링크를 내고, 그것으로 조직 이름과 관리자 계정을 정합니다. 왜 이렇게 했는지는 [ADR-0011](../adr/0011-first-setup-and-sign-in.md)에, 주소와 응답은 [첫 설정 계약](setup-contract.md)에 있습니다.

### 설치하기

저장소 루트에 `.pnpmfile.cjs`를 먼저 두고 설치하세요. Better Auth는 선택적 peer가 많습니다. 이 파일이 없으면 pnpm이 개발 의존성에서 그것들을 찾아 운영 의존성으로 넣고, 이미지에 vitest와 react-dom 같은 것이 들어갑니다.

```js
// Better Auth의 선택적 peer 가운데 여기 적은 둘만 쓴다. 나머지를 두면 pnpm이 개발 의존성을 운영 의존성으로 넣는다.
const USED = ['@opentelemetry/api', 'kysely']

module.exports = {
  hooks: {
    readPackage(pkg) {
      if (pkg.name !== 'better-auth' && !pkg.name?.startsWith('@better-auth/')) return pkg
      for (const name of Object.keys(pkg.peerDependenciesMeta ?? {})) {
        if (USED.includes(name)) continue
        delete pkg.peerDependencies[name]
        delete pkg.peerDependenciesMeta[name]
      }
      return pkg
    },
  },
}
```

```bash
pnpm add @sillplate/auth
pnpm why vitest --prod # 아무것도 나오지 않아야 합니다
```

`Dockerfile`에서 의존성을 설치하기 전에 이 파일도 복사하세요. lockfile이 이 파일의 해시를 갖고 있어, 없으면 `--frozen-lockfile` 설치가 실패합니다.

### 붙이기

1. 설정 조각에 `authConfig`를 더합니다. 배포 전 검사가 Better Auth를 불러오지 않게 서브패스에서 가져옵니다.

   ```ts
   import { authConfig } from '@sillplate/auth/config'
   import type { AuthValues } from '@sillplate/auth/config'

   export const coreFragments: ConfigFragment[] = [coreBase, authConfig, encryptionConfig, dbConfig, telemetryConfig]
   export type AppConfig = z.output<typeof serviceConfig> & CoreBaseValues & AuthValues & EncryptionValues & DbValues & TelemetryValues
   ```

2. `src/auth.ts`를 만듭니다. 서버와 명령이 같은 것을 씁니다.

   ```ts
   import { authSource, createAuth } from '@sillplate/auth'
   import { coreDbSource } from '@sillplate/db'
   import type { DbHandle } from '@sillplate/db'
   import type { AppConfig } from './config.ts'

   export const SOURCES = [coreDbSource, authSource]

   export function createAppAuth(config: AppConfig, pool: DbHandle['pool'], onWarning: (message: string) => void) {
     return createAuth({ pool, config, service: { name: 'notes', command: 'docker compose exec app notes' }, onWarning })
   }
   ```

   이 문서의 다른 코드에서 `sources: [coreDbSource]`와 `SOURCES`를 모두 이것으로 바꿉니다. `grantAppLogin`의 `grants`에는 `...authGrants`를 펼쳐 넣습니다.

3. 서버에 붙입니다. `registerCore` 뒤, 서비스의 라우트 앞입니다. 첫 설정을 마치기 전에는 이 자리가 모든 API를 401로 막습니다.

   ```ts
   import { registerAuth, sessionOf } from '@sillplate/auth/fastify' // Hono는 '@sillplate/auth/hono'의 mountAuth, sessionOf

   await registerCore(app, {
     publicConfig: async () => ({ ...publicConfig(config, schema), ...(await auth.publicConfig()) }),
     readiness: dbReadiness(probe, SOURCES, { service }),
   })
   await registerAuth(app, auth)

   app.get('/api/v1/hello', async (request, reply) => {
     const session = await sessionOf(auth, request, reply)
     if (!session) throw problems.unauthenticated()
     return { message: `hello, ${session.user.name}` }
   })
   ```

4. 포트를 잡은 뒤 키를 냅니다. **로거를 주지 마세요.** 키가 로그를 모으는 곳과 트레이스로 나갑니다.

   ```ts
   await app.listen({ host: config.HOST, port: config.PORT })
   await auth.announceSetup((line) => process.stdout.write(`${line}\n`))
   ```

5. CLI에 명령을 더합니다. `parseAuthCommand`는 이 패키지의 명령이 아니면 `null`입니다. 사용법에는 `authUsage`를 이어 붙입니다.

   ```ts
   const command = parseAuthCommand(args) // `--reset-2fa` 같은 옵션도 읽는다. `parseArgs`보다 먼저 부른다
   if (command) return await runAuthCommand(createAppAuth(config, handle.pool, console.error), command, { out: console.log, err: console.error })
   ```

### 지킬 것

- **토큰은 서비스가 먼저 확인합니다.** `sessionOf`는 세션 쿠키만 보고 `Authorization`을 읽지 않습니다. 토큰이 있으면 토큰으로 답을 정하고, 없을 때 `sessionOf`를 부르세요. 토큰으로 온 요청이 로그인, 토큰 발급, 비밀번호 변경을 할 수 없게 하세요.
- `sessionOf`는 상태를 바꾸는 요청이 다른 화면에서 왔으면 403을 던집니다. 쿠키를 직접 읽어 로그인을 확인하면 이 확인이 빠집니다.
- 로그인 없이 읽는 주소가 `/api/` 밖에 있으면(`/s/…`) `registerAuth(app, auth, { pages: (path) => !path.startsWith('/s/') })`로 첫 설정 전에 닫으세요. `/api/` 아래는 늘 닫힙니다.
- 첫 설정에서 함께 물을 것은 `setup.options`에 Zod로 적고 `setup.save`에서 저장합니다. 모든 항목에 기본값이 있어야 하고, **기본값은 닫힌 쪽**이어야 합니다. CLI로 첫 설정을 마치면 기본값을 씁니다.

  ```ts
  createAuth({
    // …
    setup: {
      options: z.object({ publicRead: z.boolean().default(false) }),
      // 조직으로 좁힌 트랜잭션이다. 던지면 첫 설정이 없던 일이 된다.
      save: (client, { orgId, options }) => client.query('UPDATE setting SET public_read = $2 WHERE org_id = $1', [orgId, options.publicRead]),
    },
  })
  ```

- 화면은 서비스가 그립니다. 화면이 지킬 것은 [첫 설정 계약](setup-contract.md) 「화면이 지킬 것」에 있습니다. **공개 주소가 `https`인데 화면이 `http`로 열렸으면 비밀값 칸을 그리기 전에 옮겨야 합니다.** 서버의 거절은 이미 늦습니다. React면 아래 「화면」의 훅이 지킵니다.
- 프록시 뒤에 두면 `TRUST_PROXY`를 꼭 적으세요. 빠뜨리면 모든 사람이 한 주소로 보입니다.
- 서버가 내는 글(설정 안내, 명령의 출력, 입력 칸의 오류, 경고)은 한국어입니다. 영어로 쓰는 서비스는 `createAuth({ language: 'en' })`을 주고, 사용법에는 `authUsage` 대신 `authUsageIn('en')`을 이어 붙입니다. `adoptAccounts`에도 `language: 'en'`을 줍니다. 화면의 글은 아래 「화면」의 `messages`로 따로 바꿉니다.
- 사용자를 가리키는 서비스의 열은 `REFERENCES core."user" (id)`로, 조직을 가리키는 열은 `REFERENCES core.organization (id)`로 외래 키를 걸 수 있습니다. 이미 데이터가 있으면 기본 조직의 줄이 생긴 뒤(첫 설정이나 `adoptAccounts` 뒤)에 겁니다.
- 일어난 일은 `onEvent`로 받습니다. 비밀값과 로그인 칸에 친 글자는 들어 있지 않습니다.

### 화면

`@sillplate/auth/react`가 첫 설정, 로그인, 복구 화면의 상태와 요청을 맡습니다. 모양은 넣지 않았습니다.

```tsx
import { createAuthClient, useAuthConfig, useSetup, useSignIn } from '@sillplate/auth/react'

const auth = createAuthClient() // 다른 언어나 말끝을 쓰면 { messages: { … } }

function SetupPage() {
  const page = useAuthConfig({ client: auth })
  if (page.status === 'failed') return <Failed message={page.error.message} onRetry={page.retry} />
  // http로 열렸으면 https로 옮기는 동안에도 여기에 머문다. 비밀값 칸을 먼저 그리지 않는다.
  if (page.status === 'loading') return <Loading />
  return page.config.setup?.required ? <SetupForm config={page.config} /> : <Navigate to="/login" />
}

function SetupForm({ config }: { config: AuthPageConfig }) {
  const setup = useSetup({ config, client: auth, onDone: (user) => enter(user), onAlreadyDone: () => navigate('/login') })
  // setup.step: 'checking' | 'key' | 'expired' | 'form' | 'enroll'
  // setup.asksProof: 옛 관리자 토큰이나 설정 키를 받는 칸도 그린다
  // setup.error?.fields.username, .password: 칸에 붙일 오류. 나머지는 setup.error.message
}

function SignInForm() {
  const signIn = useSignIn({ client: auth, onDone: (user) => enter(user) })
  // signIn.step: 'password' | 'second_factor' | 'recovery_code' | 'enroll' | 'recovery_codes'
  // signIn.submitPassword({ login, password }), signIn.busy, signIn.error
}
```

- 사람이 입력한 것은 `setup.step`에 따라 사라지지 않는 자리에 두세요. 제출하는 사이에 서버가 다시 떠서 키가 바뀌면 단계가 `key`로 돌아갑니다.
- `config.methods`, `config.secondFactors`, `setup.signInPolicies`에 있는 것만 그리세요. 나중에 는 것이 저절로 보입니다.
- 복구 화면은 `useRecovery`, 비밀번호 변경은 `useAuthRequest(auth.changePassword, …)`입니다.
- 2단계 인증을 내놓지 않는 서비스는 `step`이 `password`에만 머뭅니다.

### 2단계 인증과 패스키

화면을 모두 만든 뒤에 `createAuth`에 `secondFactor`를 주세요. 주는 순간 첫 설정에 「비밀번호와 2단계 인증」이 나오고, 고른 사람은 등록 화면이 없으면 들어오지 못합니다. 무엇이 언제 켜지는지는 [ADR-0012](../adr/0012-second-factor-and-passkeys.md)에 있습니다.

```ts
createAuth({ …, secondFactor: { encryptionKeys: config.SECRET_ENCRYPTION_KEYS } })
```

설정 조각에 `encryptionConfig`가 없었다면 함께 더하세요. `SECRET_ENCRYPTION_KEYS`가 새 필수 변수가 되므로, 이미 쓰는 서버는 **올리기 전에** `.env`에 적어야 합니다.

| 화면 | 쓰는 것 |
| --- | --- |
| 로그인의 코드 입력, 복구 코드 | `useSignIn`의 `second_factor`, `recovery_code` 단계. `signIn.methods`에 있는 것만 그린다 |
| 로그인 뒤의 복구 코드 보기 | `useSignIn`의 `recovery_codes` 단계. 코드가 하나도 남지 않은 사람에게 새로 발급한 `signIn.recoveryCodes`를 보이고 `signIn.finish`를 부른다 |
| 등록(로그인과 첫 설정의 `enroll` 단계) | `useEnrollment({ methods, onDone, onExpired })`. 인증 앱의 QR 코드와 복구 코드 보기까지 |
| 첫 설정 뒤의 패스키 권유 | `useEnrollment({ methods: ['passkey'], … })`. `auth.supportsPasskeys()`가 참일 때만 |
| 계정 보안 | `useSecurity`와 `useConfirmation` |
| 복구 | `useRecovery`의 `resetsSecondFactor`가 참이면 2단계 인증도 지워진다고 알린다 |

계정 보안에서 바꾸는 요청은 `useConfirmation`이 주는 `client`로 보냅니다. 로그인한 지 10분이 지났으면 본인 확인 창이 뜨고, 확인하면 하던 요청이 이어집니다.

```tsx
const security = useSecurity({ client: auth })
const confirmation = useConfirmation({ client: auth }) // confirmation.asking이면 비밀번호와 코드를 묻는 창을 그린다
const turnOff = useAuthRequest(confirmation.client.removeTotp, security.reload)
const enrollment = useEnrollment({ methods: ['totp', 'passkey'], client: confirmation.client, onDone: security.reload, onExpired: () => navigate('/login') })
```

- **패스키를 부르는 함수는 버튼을 누른 처리 안에서 바로 부르세요.** 앞에 다른 요청을 기다리면 브라우저가 창을 열지 않을 수 있습니다.
- 인증 앱의 QR 코드는 앱이 `totp.uri`로 그립니다. 화면 안에서 그리세요. 주소에 비밀값이 들어 있어 바깥의 QR 서비스로 보내면 안 됩니다.
- 로그인 화면의 패스키 버튼은 `config.methods`에 `passkey`가 있고 `auth.supportsPasskeys()`가 참일 때 그립니다.
- **첫 설정을 마친 서버의 로그인 방식은 `<서비스> admin sign-in-policy password-and-second-factor`로 바꿉니다.** 다시 켜지 않아도 로그인에는 바로, 이미 있는 세션에는 10초 안에 적용됩니다. 2단계 인증을 거치지 않은 로그인은 모두 끊깁니다. 명령이 보이는 계정은 바로 로그인해 등록하게 하세요. 그 전에는 비밀번호를 아는 사람이 먼저 등록할 수 있습니다.
- 인증 앱을 빼도 패스키가 남아 있으면 2단계 인증은 켜진 채입니다. 계정 보안 화면은 `overview.enabled`로 알립니다.
- **비밀번호를 서버에 보내는 CLI는 2단계 인증을 켠 계정으로 로그인하지 못합니다.** 답의 `status`가 `signed_in`이 아니면 웹에서 만든 토큰을 쓰라고 알리세요. 200만 보고 로그인된 것으로 여기면 안 됩니다.
- `PUBLIC_URL`의 호스트를 바꾸면 등록한 패스키를 쓸 수 없습니다. 서버가 뜰 때 경고합니다.
- **`SECRET_ENCRYPTION_KEYS`의 옛 키는 `<서비스> secrets renew`가 성공한 뒤에 빼세요.** 먼저 빼면 인증 앱의 코드가 통하지 않습니다. 차례는 아래 「암호화 키 바꾸기」에 있습니다.
- 켠 계정은 2단계 인증을 모르는 앞 버전으로 되돌리면 로그인되지 않습니다. 다시 올리면 그대로 돌아옵니다.

### 데스크톱 앱에서 패스키로 로그인하기

앱 안의 웹뷰에서는 패스키를 쓸 수 없습니다. 앱이 브라우저를 열고, 브라우저에서 패스키로 확인한 뒤 앱으로 돌아와 로그인합니다. 왜 이 모양인지는 [ADR-0014](../adr/0014-app-sign-in.md)에 있습니다. 화면 둘을 만든 뒤에 켜세요.

```ts
createAuth({ …, appSignIn: true })
```

앱 안의 로그인 화면입니다. `openBrowser`는 앱의 명령입니다. 화면이 주소를 넘기지 않고, 앱이 저장된 서버의 주소로 `/sign-in/app#<요청>`을 만들게 하세요.

```tsx
const signIn = useSignIn({ client: auth, onDone: (user) => enter(user) })
const app = useAppSignIn({ client: auth, open: (request) => openBrowser(request), onDone: signIn.continueWith })
// 앱이 notes://sign-in?… 링크를 받았을 때. 이 앱이 시작한 요청이 아니면 아무것도 하지 않습니다.
onAppLink(({ tag, code }) => app.accept({ tag, code }))
```

브라우저의 화면(`/sign-in/app`)입니다. `useAuthConfig`가 `ready`인 다음에 그립니다.

```tsx
const { step, approval, approve, error } = useAppApproval({ client: auth }) // step: checking, ask, approved, expired
if (approval) return <a href={`notes://sign-in?${new URLSearchParams({ server, tag: approval.tag, code: approval.code })}`}>앱으로 돌아가기</a>
```

- **이미 로그인된 브라우저여도 버튼을 눌러 패스키로 다시 확인하게 하세요.** 훅은 저절로 승인하지 않습니다.
- 숫자(`approval.code`)는 접어 두고, 펴면 **「다른 사람에게 알려 주지 마세요」**를 함께 보이세요. 남이 보낸 링크를 승인했더라도 숫자를 알려 주지 않으면 그 사람의 앱은 열리지 않습니다.
- 누구로 로그인되는지(`approval.user`)를 보이고, 다시 `approve`를 부르는 「다른 계정」 버튼을 두세요. 누르는 순간 앞 숫자는 끝납니다.
- 링크를 앱과 서버의 로그에 적지 마세요. 숫자가 들어 있습니다.
- 앱은 링크의 서버가 저장된 서버와 같을 때만 화면에 넘기세요. 앱이 여러 서버를 오갈 수 있으면 다른 서버의 숫자가 섞입니다.
- 오류의 글을 바꿔 쓰는 서비스는 `createAuthClient({ messages })`에 `AppSignInErrorKind`의 셋도 넣으세요. `AuthErrorKind`에는 들어 있지 않습니다.
- 앱의 링크가 듣지 않을 수 있습니다. 앱에도 숫자를 직접 넣는 칸(`app.submitCode`)을 두세요.
- 웹뷰의 `auth.supportsPasskeys()`는 믿을 수 없습니다. 앱 안에서는 `{ ...auth, supportsPasskeys: () => true }`를 `useSignIn`에 주고, 패스키 버튼이 `app.start`를 부르게 하세요.

### CLI와 앱을 브라우저에서 승인해 연결하기

2단계 인증을 켠 사람은 CLI나 앱에서 비밀번호만으로 토큰을 받을 수 없습니다. 로그인한 브라우저에서 승인하게 하세요. 왜 이 모양인지는 [ADR-0015](../adr/0015-connecting-programs.md)에 있습니다. 승인 화면(`/connect`)을 만든 뒤에 켭니다.

```ts
createAuth({
  // …
  connect: {
    // 프로그램이 함께 보내는 것. 주소에 실리므로 짧게 둔다. 흔한 값은 기본값으로 두어 보내지 않게 한다.
    data: z.object({ scope: z.enum(['read', 'write']).default('write') }).prefault({}),
    // 화면에 보일 것. 이 사람이 승인할 수 없으면 HttpProblem을 던진다.
    review: ({ data }) => ({ scope: data.scope }),
    // 토큰을 만든다. 숫자를 쓴 것으로 적는 트랜잭션 안이고, 조직으로 좁히지 않은 연결이다.
    issue: async (client, { user, name, data }) => {
      const token = createToken()
      await client.query('INSERT INTO token (id, user_id, name, scope, hash) VALUES ($1, $2, $3, $4, $5)', [
        randomUUID(), user.id, name || 'CLI', data.scope, hashOf(token),
      ])
      return { token }
    },
  },
})
```

- **화면에서 만들 수 있는 토큰보다 힘이 큰 것을 내주면 `confirm: true`를 더하세요.** 승인하기 전에 본인 확인을 묻습니다. 로그인하거나 확인한 지 10분이 안 됐으면 묻지 않습니다.
- `issue`에서 권한을 다시 보세요. 승인한 뒤에 멤버에서 빠졌을 수 있습니다. 조직별 표에는 `enterTenantClient`로 좁힌 뒤 넣습니다.
- **CSP의 `form-action`에 `http://127.0.0.1:*`을 더하세요**: `form-action 'self' http://127.0.0.1:*`. 승인한 화면이 내 컴퓨터의 CLI로 숫자를 폼에 담아 보냅니다. 빠뜨리면 버튼을 눌러도 아무 일이 없습니다. `frame-ancestors 'none'`도 있어야 합니다.
- `name`은 프로그램이 적은 글입니다. 화면에서 `<bdi>`로 떼어 놓고, 비어 있을 때의 말을 두세요.
- 앱이 서버와 다른 출처에서 부르면(웹뷰의 `tauri://localhost`) `/api/auth/connect/start`와 `/api/auth/connect/finish`에 CORS 머리말을 다세요. `Access-Control-Allow-Credentials`는 주지 않습니다.

CLI와 앱은 `@sillplate/auth/connect`를 씁니다. 아무것도 import하지 않으므로 **CLI의 묶음에 넣으세요.** 의존성으로 두면 DB와 서버의 것까지 설치됩니다.

```ts
import { ConnectError, startConnect } from '@sillplate/auth/connect'
import { openBrowser, openWayBack } from '@sillplate/auth/connect/node' // 앱에서는 쓰지 않는다

async function login(server: string, { noBrowser = false } = {}) {
  const input = { server, name: hostname() }
  // SSH로 들어온 컴퓨터에서는 사람의 브라우저가 다른 곳에 있다.
  const remote = noBrowser || process.env.SSH_CONNECTION !== undefined
  if (!remote) {
    const back = await openWayBack()
    try {
      const connect = await startConnect<{ token: string }>({ ...input, returnTo: back.address })
      // 열고 나서 코드를 보인다. 열지 못하면 아래에서 숫자를 물으므로, 먼저 보이면 코드가 둘이 된다.
      if (await openBrowser(connect.url)) {
        console.error(`확인 코드: ${connect.code}\n브라우저에 같은 코드가 표시되면 승인하세요`)
        console.error(`브라우저가 열리지 않으면 이 주소를 여세요\n${connect.url}`)
        return await back.receive(connect.tag, async (came) => {
          if ('denied' in came) return { page: '거부했습니다. 이 탭은 닫아도 됩니다.', value: null }
          const { result } = await connect.finish(came.code)
          await saveToken(server, result.token)
          return { page: '로그인했습니다. 이 탭은 닫아도 됩니다.', value: result }
        }, { signal: AbortSignal.timeout(15 * 60_000), failed: '로그인하지 못했습니다. 터미널을 확인하세요.' })
      }
    } finally {
      await back.close()
    }
  }
  // 브라우저를 열지 못한 곳(컨테이너)도 여기로 온다.
  const connect = await startConnect<{ token: string }>(input)
  console.error(`내 컴퓨터의 브라우저에서 이 주소를 열어 승인하세요\n${connect.url}`)
  for (;;) {
    try {
      const { result } = await connect.finish(await ask('브라우저에 나온 숫자: '))
      await saveToken(server, result.token)
      return result
    } catch (e) {
      if (!(e instanceof ConnectError) || e.kind !== 'connect_code_invalid') throw e
      console.error('숫자가 일치하지 않습니다. 다시 입력하세요')
    }
  }
}
```

- `ConnectError`의 `kind`가 `unsupported`면 이 길이 없는 옛 서버입니다. 비밀번호를 묻던 길로 가세요.
- 여는 주소는 길어 터미널에서 줄이 나뉩니다. 한 줄에 그 주소만 출력하세요. 앞뒤에 글을 붙이면 복사할 때 섞입니다.

**승인 화면(`/connect`)은 `useConnect`로 만듭니다.** 상태와 요청은 훅이 맡고, 모양과 글은 서비스가 정합니다. 글은 서비스마다 같게 아래를 씁니다.

```tsx
import { createAuthClient, useAuthConfig, useConnect } from '@sillplate/auth/react'

const auth = createAuthClient()
type Details = { scope: 'read' | 'write' } // 서버의 connect.review가 답하는 것

export function ConnectPage() {
  const config = useAuthConfig({ client: auth })
  return config.status === 'ready' ? <Connect /> : null // http로 열렸으면 https로 옮긴 다음이다
}

function Connect() {
  const connect = useConnect<Details>({ client: auth })
  const error = connect.error && <Alert>{connect.error.message}</Alert>
  switch (connect.step) {
    case 'checking':
      return <Page title="CLI 로그인 승인">불러오는 중입니다.</Page>
    case 'signed_out': // 다른 주소로 보내지 않고 여기에 그린다
      return <SignIn onDone={() => void connect.reload()} />
    case 'ask': {
      const { asked, accountChanged, busy, approve, deny } = connect
      return (
        <Page title="CLI 로그인 승인">
          {accountChanged && <Alert>이 브라우저의 계정이 변경되었습니다. 계정을 확인하고 다시 승인하세요.</Alert>}
          {error}
          {asked.code ? (
            <p>터미널에 표시된 코드와 같을 때만 승인하세요. <strong>{asked.code}</strong></p>
          ) : (
            <Alert>방금 직접 실행한 로그인이 아니면 거부하세요. 다른 사람이 보낸 링크일 수 있습니다.</Alert>
          )}
          <dl>
            <dt>기기</dt><dd><bdi>{asked.claimed.deviceName || '이름 없는 기기'}</bdi></dd>
            <dt>권한</dt><dd>{asked.details.scope === 'write' ? '읽기와 쓰기' : '읽기'}</dd>
            <dt>승인하는 계정</dt><dd><bdi>{asked.user.username}</bdi></dd>
          </dl>
          {!asked.code && <p>승인하면 숫자가 나옵니다. 그 숫자를 터미널에 입력하세요.</p>}
          <button disabled={busy} onClick={() => void deny()}>거부</button>
          <button disabled={busy} onClick={() => void approve()}>승인</button>
        </Page>
      )
    }
    case 'confirm': // connect에 confirm: true를 준 서비스만. 계정 보안의 본인 확인 창을 그대로 쓴다
      return <ConfirmIdentity confirmation={connect.confirmation} />
    case 'sending':
      return <Page title="CLI 로그인 승인">터미널로 보내는 중입니다.</Page>
    case 'returned':
      return <Page title="터미널을 확인하세요">터미널에서 로그인되지 않았으면 다음 명령을 실행하세요. <code>notes login --no-browser</code></Page>
    case 'number':
      return (
        <Page title="터미널에 숫자를 입력하세요">
          <output>{connect.number}</output>
          <p>{connect.minutesLeft}분 안에 입력하세요. 다른 사람에게 알려 주지 마세요. 알려 주면 그 사람이 이 계정으로 로그인합니다.</p>
        </Page>
      )
    case 'connected':
      return <Page title="연결되었습니다">이 탭은 닫아도 됩니다.</Page>
    case 'denied':
      return <Page title="거부했습니다">이 탭은 닫아도 됩니다.</Page>
    case 'expired':
      return <Page title="CLI 로그인 승인">{error}</Page>
    case 'failed':
      return <Page title="CLI 로그인 승인">{error}<button onClick={() => void connect.reload()}>다시 시도</button></Page>
  }
}
```

훅이 지키는 것은 다시 만들지 마세요: 승인은 누른 때 한 번, 보인 계정이 아니면 거절하고 다시 보이기, 링크와 숫자를 주소와 방문 기록에 남기지 않기, `127.0.0.1`로만 보내기, 서버의 시각으로 끝내기, 뒤로 왔을 때 지난 숫자 지우기.

화면이 지킬 것은 이렇습니다.

- **로그인 화면을 같은 자리에 그리세요.** `/login`으로 보내거나 화면을 새로 읽으면 무엇을 승인하려던 것인지 사라집니다. 링크를 어디에도 적어 두지 않기 때문입니다.
- **`approve`는 버튼을 누른 처리에서만 부르세요.** 이펙트에서 부르면 링크를 여는 것만으로 승인됩니다.
- `claimed.deviceName`은 프로그램이 적은 글입니다. 「기기」라는 이름표 옆에 `<bdi>`로 떼어 그리고, 제목이나 문장에 끼우지 마세요.
- 견줄 코드(`asked.code`)와 경고는 둘 가운데 하나만 보이세요. 코드가 둘이면 헷갈립니다.
- 숫자를 다른 상태나 저장소, 로그로 옮기지 마세요. 화면을 녹화하는 도구를 쓰면 이 화면을 가리세요. 「복사」는 누른 때만 합니다.
- `minutesLeft`는 1분마다 바뀝니다. `aria-live` 안에 두지 마세요. 단계가 바뀌면 제목으로 포커스를 옮깁니다.
- 본인 확인에서 코드를 물을지는 `useSecurity`의 `overview.enabled`로 정합니다.

**비밀번호를 보내는 옛 주소는 남겨 두고 `auth.passwordAlone`으로 확인하세요.** 세션을 만들지 않고, 비밀번호만으로 들어올 수 있는 사람만 돌려줍니다.

```ts
app.post('/api/cli/token', async (request) => {
  const user = await auth.passwordAlone(toAuthRequest(request), request.body) // 아니면 403을 던진다
  return issueToken(user)
})
```

- 2단계 인증을 켠 사람은 `reason: 'second_factor_required'`, 필수인 서버에서 아직 등록하지 않은 사람은 `second_factor_setup_required`입니다. 앞의 사람에게는 프로그램을 업데이트하라고, 뒤의 사람에게는 화면에서 먼저 등록하라고 알리세요. 이미 내보낸 프로그램이 읽을 수 있는 모양으로 바꿔 답하세요.
- **2단계 인증을 켜지 않은 사람이 사람 없는 자리에서 쓰던 길은 계속 돼야 합니다**: 환경 변수나 파이프로 준 비밀번호. 새 CLI도 비밀번호가 이미 주어졌으면 브라우저를 열지 말고 이 길로 가세요.

### 암호화 키 바꾸기

서비스의 배포 안내에 이 차례를 적으세요.

1. `.env`의 `SECRET_ENCRYPTION_KEYS`에서 새 키를 **앞에** 더합니다: `k2:<새 키>,k1:<옛 키>`
2. 서버를 모두 `docker compose up -d`로 다시 시작합니다. `docker compose restart`는 바뀐 `.env`를 읽지 않습니다.
3. `<서비스> secrets renew`를 실행합니다.
4. 「로그인에는 이제 옛 키가 필요 없습니다」가 나오면 옛 키를 뺍니다.

명령은 옛 키가 필요한 인증 앱이 하나라도 남으면 키마다 몇 개인지 보이고 종료 코드 1로 끝납니다. 서버가 아는 키가 하나뿐일 때도 그 이름을 말하고 1로 끝납니다. 새 키를 아직 읽지 않았거나 이미 옛 키를 뺀 것입니다. 그래서 이 명령은 키를 바꿀 때만 실행하세요. 중간에 꺼져도 다시 실행하면 이어집니다. 서비스가 같은 키로 암호화한 다른 값이 있으면 그것도 옮긴 뒤에 빼세요. 이 명령은 인증 앱의 것만 옮깁니다.

### WebSocket과 오래 여는 연결

악수에는 `sessionOf` 대신 `peekSession`을 쓰세요. 악수의 응답에는 쿠키를 실을 수 없어, `sessionOf`를 부르면 세션만 늘고 계속 쓰던 사람의 쿠키가 먼저 끝납니다.

```ts
import { fromIncoming } from '@sillplate/auth'

io.use(async (socket, next) => {
  try {
    const person = await auth.peekSession(fromIncoming(socket.request)) // 다른 사이트의 화면이 열었으면 던진다
    if (!person) return next(new Error('unauthenticated'))
    socket.data = { userId: person.user.id, sessionId: person.session?.id ?? null }
    next()
  } catch (e) {
    next(e as Error)
  }
})
```

연결은 세션보다 오래 삽니다. 끊긴 세션의 연결을 닫는 것은 둘을 함께 씁니다.

```ts
const close = (gone: (sessionId: string) => boolean) => {
  for (const socket of io.sockets.sockets.values()) {
    const { sessionId } = socket.data
    if (sessionId && gone(sessionId)) socket.disconnect(true)
  }
}

// 1. 이 프로세스가 끊은 것은 바로 닫는다.
createAuth({ …, onSessionsEnded: (ids) => close((id) => ids.includes(id)) })

// 2. 나머지는 1분마다 묻는다. 연결이 몇 개든 질의는 하나다.
setInterval(async () => {
  const open = [...io.sockets.sockets.values()].flatMap((s) => s.data.sessionId ?? [])
  const live = await auth.liveSessions(open)
  close((id) => open.includes(id) && !live.has(id))
}, 60_000)
```

- **`onSessionsEnded`만 쓰면 안 됩니다.** `admin sign-in-policy`, `admin reset-link`로 만든 링크를 다른 인스턴스에서 쓴 것처럼 다른 프로세스가 끊은 세션은 오지 않습니다. 기한이 지난 것도 오지 않습니다.
- 타이머 안의 오류를 잡으세요. DB에 잠깐 닿지 못했다고 연결을 닫거나 프로세스를 끝내지 않습니다.
- 옮기는 동안(첫째 릴리스)에는 `session`이 `null`일 수 있습니다. 옛 쿠키로 연 연결입니다. 배포하는 순간 열려 있던 탭이 그렇습니다. 이 연결은 `previous.sessions.revokeAll`과 `revoke`에서 서비스가 닫고, 1분마다 묻는 자리에서는 옛 세션이 살아 있는지 함께 보세요.

### 저장하는 동안 로그인이 끝나지 않게 하기

잠금을 오래 기다리는 저장은, 기다리는 사이에 그 사람이 로그아웃하거나 내보내져도 그 이름으로 커밋됩니다. `withTenant`와 `withTenantClient`의 `before`에서 세션을 붙드세요.

```ts
await withTenant(db, orgId, (trx) => savePage(trx, page), mode, {
  // 조직으로 좁히기 전이다. 좁힌 뒤에는 세션의 표를 읽을 수 없다.
  before: async (client) => {
    if (!(await auth.holdSession(client, session.id))) throw problems.unauthenticated()
  },
})
```

- 커밋할 때까지 그 세션을 끊지 못합니다. **로그아웃과 비밀번호 변경은 남은 저장 시간만큼 기다립니다.** 몇 초 안에 끝나는 저장에만 쓰세요.
- 붙든 뒤에 계정이나 멤버의 줄을 잠가도 됩니다. core는 늘 세션을 먼저 잠급니다.
- **내보내기와 비활성은 세션을 같은 트랜잭션에서 지우지 마세요.** 커밋한 뒤 `auth.endSessions`를 부릅니다. 한 트랜잭션에서 하면 저장과 서로 기다리다 한쪽이 오류로 끝납니다.

### 계정을 막기

비활성, 정지처럼 서비스가 정하는 것은 `blockSignIn`으로 알립니다. 비밀번호, 둘째 단계, 패스키, 복구 링크, 옛 쿠키가 모두 이것을 지납니다.

```ts
createAuth({
  // …
  blockSignIn: async ({ id }) => ((await isDisabled(id)) ? { userMessage: '비활성화된 계정입니다. 관리자에게 문의하세요.' } : null),
})

async function disable(userId: string) {
  await saveDisabled(userId) // 1. 먼저 저장한다
  await auth.endSessions(userId) // 2. 그다음 끊는다
  await auth.revokeRecoveryLink(userId)
}
```

- **저장한 다음에 `endSessions`를 부르세요.** 차례를 바꾸면 그사이 로그인한 사람의 세션이 남습니다.
- 비밀번호가 맞은 사람에게만 막혔다고 말합니다. 틀리면 없는 계정과 같은 답입니다. 서비스도 로그인 전에 막힌 계정인지 알려 주는 주소를 만들지 마세요.
- 화면에는 `error.message`가 `userMessage`로 옵니다. 따로 그리려면 `error.reason === 'account_blocked'`로 가립니다.
- 이미 로그인한 세션과 서비스의 토큰에는 묻지 않습니다. 토큰은 서비스가 확인할 때 함께 봅니다.

### 초대로 가입하기

서비스의 줄과 계정을 한 트랜잭션에서 만듭니다. 되돌리면 계정도 남지 않습니다.

```ts
const client = await pool.connect()
try {
  await client.query('BEGIN')
  // 조직으로 좁히기 전에 부른다. 좁힌 뒤의 역할은 core의 표를 쓰지 못한다.
  const { id } = await auth.createAccount(client, { usernameHint: handle, email, name, password })
  await enterTenantClient(client, orgId, mode)
  await useInvite(client, token, id)
  await client.query('COMMIT')
} catch (e) {
  await client.query('ROLLBACK')
  throw e
} finally {
  client.release()
}
```

- 사용자 이름을 묻는 서비스는 `username`을, 묻지 않는 서비스는 `usernameHint`를 줍니다. 뒤의 것은 겹치면 숫자를 붙입니다.
- 규칙에 어긋나면 400(`errors`에 칸마다), 겹치면 409(`username_taken`, `email_taken`)를 던집니다.
- 이메일은 로그인 이름으로만 씁니다. 그 주소로 보낸 링크로 들어온 사람이면 `emailVerified: true`를 줍니다.
- `onEvent`로 알리지 않습니다. 커밋했는지 이 함수는 모릅니다. 서비스의 기록에 남기세요.
- 기본 조직에 넣습니다. 조직이 따로 있으면 `organizations: [{ id, role }]`을 줍니다.

계정마다 서비스의 줄이 있어야 하면 `saveAccount`도 주세요. 첫 관리자와 `admin create`로 만든 사람이 여기로 옵니다.

```ts
createAuth({
  // …
  saveAccount: async (client, { id, username, orgId, organizationRole }) => {
    // 조직별이 아닌 표에 쓸 것이 있으면 좁히기 전에 쓴다.
    await enterTenantClient(client, orgId ?? ownOrgId, mode)
    await client.query('INSERT INTO person (org_id, user_id, handle, role) VALUES ($1, $2, $3, $4)', [orgId ?? ownOrgId, id, username, organizationRole ?? 'admin'])
  },
})
```

- 던지면 계정도 만들어지지 않습니다.
- `orgId`가 `null`이면 기본 조직이 없는 서버입니다. 자기 조직을 옮겨 온 서비스가 그렇습니다. 어느 조직에 넣을지 서비스가 정합니다.

### 이미 로그인이 있는 서비스

릴리스를 둘로 나눕니다. 첫째 릴리스에서는 앞 버전으로 되돌릴 수 있어야 합니다(ADR-0011 「이미 쓰는 서버를 옮기는 법」).

```ts
import { adoptAccounts, readCookie } from '@sillplate/auth'

// migrate: 서비스의 마이그레이션 뒤에, 첫째 릴리스 동안 실행할 때마다 부른다.
await adoptAccounts(pool, {
  organizationName: '우리 팀',
  accounts: users.map((u) => ({ id: u.id, email: u.email, name: u.name, role: u.admin ? 'admin' : 'user', passwordHash: u.password_hash })),
})

// createAuth의 previous: 첫째 릴리스에서만 준다.
const previous = {
  password: { hash: hashPassword, verify: (hash, password) => verifyPassword(password, hash) }, // 옛 코드의 함수
  savePassword: (client, { userId, hash }) => client.query('UPDATE users SET password_hash = $2 WHERE id = $1', [userId, hash]),
  sessions: {
    find: (request) => ownerOfOldSession(readCookie(request, 'notes_session')),
    revoke: async (request) => {
      await deleteOldSession(readCookie(request, 'notes_session'))
      return ['notes_session=; Max-Age=0; Path=/']
    },
    revokeAll: (client, userId) => client.query('DELETE FROM sessions WHERE user_id = $1', [userId]),
  },
}
```

- **옛 비밀번호와 로그인 상태가 그대로 통합니다.** 비밀번호를 바꾸면 옛 꼴로 만들어 두 곳에 쓰므로, 앞 버전으로 되돌려도 새 비밀번호로 들어옵니다.
- `adoptAccounts`는 옛 표를 기준으로 맞춥니다. 되돌렸다가 다시 올린 서버에서 그사이 바뀐 비밀번호를 가져옵니다. 그사이 **지운** 계정은 지우지 않으므로 다시 올린 뒤 한 번 더 지우세요.
- `accounts`는 만든 순서로 주세요. 대소문자만 다른 이메일이 둘이면 앞의 계정이 그 이메일로 로그인하고, 나머지는 사용자 이름으로 로그인합니다. 어느 계정인지 `onWarning`으로 알립니다.
- 옮긴 이메일은 로그인 이름으로만 씁니다. 확인된 이메일이 아니므로 `email_verified`는 `false`입니다.
- 옛 패스키도 `passkeys`로 옮길 수 있습니다. 등록할 때 준 `user.id`를 `userHandle`에 그대로 넣으세요. 기기가 로그인할 때마다 보내는 값이라, 틀리면 그 패스키로 들어오지 못합니다.

  ```ts
  accounts: [{
    id: owner.id, username: owner.name, role: 'admin', passwordHash: owner.passwordHash,
    passkeys: old.passkeys.map((k) => ({
      credentialId: k.id, publicKey: k.publicKey, counter: k.counter, transports: k.transports,
      userHandle: old.passkeyUserId, rpId: k.rpID, name: k.name, createdAt: new Date(k.created),
    })),
  }],
  ```

  그 계정을 처음 옮길 때만 들어갑니다. 지문이나 PIN 없이 등록한 기기와 `PUBLIC_URL`이 아닌 주소에서 등록한 것은 통하지 않습니다. 비밀번호로는 들어옵니다.
- 이 동안 새로 가입한 사람도 앞 버전에서 로그인할 수 있어야 합니다. `previous.savePassword`를 주면 `createAccount`의 결과와 `saveAccount`의 인자에 저장한 해시(`passwordHash`)가 오므로, 같은 트랜잭션에서 옛 표에도 넣으세요.
- 옛 쿠키의 이름은 새 쿠키(`<service.name>.session_token`)와 달라야 합니다.
- 관리자 토큰만 있던 서비스는 `adoptAccounts` 대신 `setup.verifyPreviousToken`을 주고, 없어진 변수를 `checkConfig`의 `retired`에 적습니다. 그러면 계정을 만들기 전에도 API가 토큰을 받고, 첫 설정을 옛 토큰으로도 할 수 있습니다.

  ```ts
  checkConfig({ …, retired: { NOTES_ADMIN_TOKEN: '로그인은 첫 설정에서 만든 계정으로 합니다. 이 줄을 지우세요.' } })
  ```

- **다른 DB(SQLite 등)에서 데이터를 옮겨 오는 서비스는 옮긴 뒤 `adoptInstance(pool)`를 부르세요.** core의 마이그레이션이 도는 때 `public`이 비어 있어 새로 설치한 서버로 보입니다. 부르지 않으면 계정을 만들 때까지 쓰던 토큰이 모두 401입니다. 이미 PostgreSQL을 쓰던 서버는 부를 일이 없습니다.
- 첫째 릴리스에는 서비스 마이그레이션을 더하지 않는 것이 좋습니다. 하나라도 더하면 되돌릴 때 `migrate`를 건너뛰어야 합니다(「앞 버전으로 되돌리기」).

### 시험

`@sillplate/testing/setup-contract`의 `checkSetupContract`가 떠 있는 서버를 밖에서 두드려 계약 전체를 확인합니다. 빈 서버에만 쓰세요. 기준 앱의 `test/contract.test.ts`처럼 서버를 프로세스로 띄우고 앱 전용 DB 로그인으로 접속하게 하면 배포한 것과 같습니다.

```ts
const checked = await checkSetupContract({
  baseUrl: 'http://127.0.0.1:3000',
  publicUrl: 'https://notes.example.test',
  readLog: () => stdout,
  run: (args) => runInContainer(['notes', ...args]),
  protectedPaths: ['/api/v1/hello'],
})
expect(checked.length).toBeGreaterThan(0)
```

라우트만 시험할 때는 `auth.createAdmin({ username, password })`로 첫 설정을 마치고 `POST /api/auth/sign-in`으로 쿠키를 받으세요.

## 서비스 마이그레이션

마이그레이션은 두 갈래입니다(ADR-0005 「core와 서비스의 마이그레이션 분리」).

| | core | 서비스 |
| --- | --- | --- |
| 파일 | `@sillplate/db` 패키지 안의 SQL(`migrations/`) | 서비스 저장소. 서비스가 고른 도구 |
| 기록 | `core.schema_migrations` | 서비스 도구의 기록 테이블(Kysely는 `public.kysely_migration`과 `public.kysely_migration_lock`) |
| 실행 순서 | 먼저 | core 다음 |
| 스키마 | `core` | `public`만 |

core 실행기 `runMigrations`는 `service` 훅(`ServiceMigrator`)을 받아 core 다음에 실행합니다. 둘 다 한 어드바이저리 잠금 안에서 돌므로 컨테이너가 동시에 시작해도 한 번만 적용됩니다.

`src/migrations.ts`에서 Kysely `Migrator`를 훅으로 감쌉니다. 다른 도구(drizzle-kit 등)를 쓰면 `migrate`와 `pending`만 그 도구로 바꾸세요.

```ts
import type { ServiceMigrator } from '@sillplate/db'
import { sql } from 'kysely'
import type { Kysely } from 'kysely'
import { Migrator } from 'kysely/migration'
import type { Migration } from 'kysely/migration'

// 이름순으로 실행된다. 배포한 항목은 고치지 않고 새 항목을 더한다(ADR-0005 「앞으로만 진행」).
const migrations: Record<string, Migration> = {
  '0001_create_note': {
    async up(db) {
      await sql`CREATE TABLE public.note (id uuid PRIMARY KEY, org_id uuid NOT NULL, body text NOT NULL)`.execute(db)
      await sql`CREATE INDEX note_org_id_idx ON public.note (org_id)`.execute(db)
      await sql`SELECT core.enable_tenant_rls('public.note')`.execute(db)
    },
  },
}

export function serviceMigrator(db: Kysely<unknown>): ServiceMigrator {
  const migrator = new Migrator({ db, provider: { getMigrations: async () => migrations }, migrationTableSchema: 'public' })
  return {
    name: 'notes',
    async migrate() {
      const { error } = await migrator.migrateToLatest()
      if (error) throw error
    },
    async pending() {
      return (await migrator.getMigrations()).filter((m) => !m.executedAt).length
    },
  }
}
```

- `migrationTableSchema`는 처음 정한 값을 바꾸지 마세요(ADR-0005 「Postgres 스키마 분리」). 빼면 Kysely는 기록 테이블을 접속 사용자의 `search_path` 첫 스키마에 만듭니다.
- 조직 데이터를 담는 테이블은 `org_id uuid NOT NULL`을 갖고, 만든 직후 `core.enable_tenant_rls('public.<테이블>')`을 부릅니다. RLS와 정책 `tenant_isolation`을 켜고, `roles` 모드면 `app_user`·`app_system`에 권한을 줍니다.
- `pending`은 필수입니다. 아직 적용하지 않은 서비스 마이그레이션의 수를 돌려주세요. 틀린 값을 주면 적용하지 않은 채 앱이 뜹니다.
- 서비스 마이그레이션은 `core` 스키마를 고치지 않습니다. drizzle-kit 같은 비교형 도구는 `public`만 관리하도록 설정하세요(ADR-0005 「Postgres 스키마 분리」).
- 서비스 훅은 잠금 연결과 다른 풀 연결을 하나 더 씁니다. `DATABASE_POOL_MAX`가 2 이상이어야 합니다(기본 `10`).
- 서비스 객체의 소유자는 로그인 사용자입니다. core 파일만 `roles` 모드에서 `app_owner`로 실행됩니다(ADR-0008 「DB 모드」).

### RLS를 켠 뒤에 데이터 고치기

`core.enable_tenant_rls`를 부른 뒤의 마이그레이션에서 행을 읽거나 고칠 때는 `withAllOrgs`로 감싸세요. 감싸지 않으면 `single` 모드에서 **오류 없이 0행을 고치고 성공으로 끝납니다**(ADR-0005 「RLS를 켠 뒤의 데이터 마이그레이션」).

```ts
import { withAllOrgs } from '@sillplate/db'

export const trimBodies: Migration = {
  async up(db) {
    await withAllOrgs(db, (trx) => sql`UPDATE public.note SET body = trim(body)`.execute(trx))
  },
}
```

- 열린 트랜잭션 안에서만 됩니다. Kysely의 `Migrator`는 마이그레이션을 트랜잭션으로 감쌉니다.
- `ALTER TABLE` 같은 문장은 밖에 두세요.
- 요청을 처리하는 코드에서는 `withTenant`와 `withSystem`을 씁니다.

### Kysely가 아닌 도구로 조직 데이터 읽기

Kysely는 `createDb<Tables>(config)`, `createProbeDb<Tables>(config)`로 서비스의 테이블 타입을 받습니다. Drizzle이나 `pg`로 쿼리하면 `withTenantClient`를 쓰세요. 역할과 조직을 정한 연결을 받습니다.

```ts
import { withTenantClient } from '@sillplate/db'
import { drizzle } from 'drizzle-orm/node-postgres'

const notes = await withTenantClient(pool, orgId, (client) => drizzle({ client }).select().from(note), mode, {
  isolationLevel: 'repeatable read', // 여러 테이블을 한 시점으로 읽을 때만
})
```

> [!WARNING]
> 콜백 안에서 `drizzle({ client }).transaction()`을 부르지 마세요. `BEGIN`과 `COMMIT`을 보내 바깥 트랜잭션을 끝내고, 그 뒤의 쿼리는 조직의 범위 밖에서 돕니다. 콜백에 넘기는 타입에서 `transaction`을 빼 두면 실수를 컴파일러가 잡습니다.

Drizzle로 마이그레이션하면 `pending`을 파일 수에서 적용한 수를 빼서 구하지 말고, 적용하지 않은 파일이 있는지 하나씩 보세요. 브랜치를 합치며 앞 번호의 파일이 늦게 들어오면 Drizzle이 말없이 건너뜁니다.

### 실행 시점

기본은 배포의 **별도 단계**입니다. 앱보다 먼저 `<서비스> migrate`를 한 번 실행합니다(Compose의 `migrate` 서비스, Helm의 설치·업그레이드 전 Job). 컨테이너 하나로 띄우는 단순 셀프호스트만 `MIGRATE_ON_START=true`로 시작할 때 실행합니다. 미적용 마이그레이션이 있으면 앱은 시작을 거부하고 실행할 명령을 알려 줍니다(ADR-0005 「실행 방식」).

### 앞 버전으로 되돌리기

앱은 바로 앞 릴리스까지 DB를 그대로 둔 채 되돌릴 수 있습니다. 앞 버전의 앱은 자기가 모르는 core 마이그레이션이 적용돼 있어도 뜨고 `/ready`가 200입니다. 앞 버전의 `migrate`는 거부합니다(ADR-0005 「앞 버전의 앱과 새 스키마」). 그래서 되돌릴 때는 `migrate` 단계를 건너뜁니다.

```bash
docker compose up -d --no-deps app
```

`MIGRATE_ON_START=true`로 띄우던 설치는 되돌리는 동안 `false`로 바꾸세요. `migrate status`는 모르는 마이그레이션을 `ahead`로 보여 줍니다.

> [!NOTE]
> 이 동작은 `@sillplate/db` 0.2.0부터입니다. 0.1.x로 만든 앱은 0.2.0의 마이그레이션이 적용된 DB에서 뜨지 않습니다.

### 이미 데이터가 있는 테이블

기존 테이블에 조직을 넣을 때는 릴리스를 둘로 나눕니다. 까닭과 전체 규칙은 [ADR-0010](../adr/0010-adopting-existing-services.md) 「데이터가 있는 테이블을 바꾸는 순서」에 있습니다.

첫째 릴리스의 마이그레이션입니다. 기본 조직의 ID(`@sillplate/config`의 `DEFAULT_ORG_ID`)를 글자로 적습니다. 같은 릴리스에서 이 테이블의 쿼리를 모두 `withTenant` 안으로 옮깁니다.

```sql
ALTER TABLE public.note ADD COLUMN org_id uuid DEFAULT '00000000-0000-7000-8000-000000000001';
CREATE UNIQUE INDEX note_org_id_slug_key ON public.note (org_id, slug);
SELECT core.grant_tenant_access('public.note');
```

둘째 릴리스의 마이그레이션입니다.

```sql
ALTER TABLE public.note ALTER COLUMN org_id DROP DEFAULT, ALTER COLUMN org_id SET NOT NULL;
ALTER TABLE public.note DROP CONSTRAINT note_slug_key;
SELECT core.enable_tenant_rls('public.note');
```

> [!WARNING]
> `core.grant_tenant_access`는 권한만 줍니다. `core.enable_tenant_rls`를 부르기 전에는 `withTenant` 안에서도 모든 조직의 행이 보입니다. 그 전에 두 번째 조직을 만들지 마세요.

사용자·로그인 테이블처럼 `org_id`가 없는 테이블을 `withTenant` 안에서 읽으려면 필요한 열만 여세요. 통째로 열면 비밀번호 해시까지 읽힙니다.

```sql
DO $$
BEGIN
  IF (SELECT mode FROM core.db_mode) = 'roles' THEN
    GRANT SELECT (id, email, name) ON public.users TO app_user;
  END IF;
END
$$;
```

다른 DB(SQLite 등)에서 PostgreSQL로 옮겨 오는 서비스는 릴리스를 나누지 않습니다. 규칙은 ADR-0010 「다른 DB에서 옮겨 올 때」에 있습니다.

## CLI와 종료 처리

`src/cli.ts`는 이미지의 진입점입니다. 배포 템플릿이 가정하는 명령 `serve`(기본), `migrate`, `migrate status`, `config check`, `config check --compose <서비스>`, `grant-app-login <로그인>`을 냅니다([templates/README.md](../../templates/README.md) 「이미지가 지켜야 할 약속」).

```ts
import { text } from 'node:stream/consumers'
import { composeEnvironment, ConfigError, formatConfigCheck } from '@sillplate/config'
import type { CheckResult } from '@sillplate/config'
import {
  assertMigrationsApplied,
  coreDbSource,
  createDb,
  createProbeDb,
  getDbMode,
  getMigrationStatus,
  grantAppLogin,
  MigrationError,
  MigrationPendingError,
  runMigrations,
} from '@sillplate/db'
import { createLogger } from '@sillplate/telemetry'
import { checkAppConfig, readConfig, schema } from './config.ts'
import type { AppConfig } from './config.ts'
// --import로 이미 실행된 모듈과 같은 인스턴스다. 종료할 때 shutdown()을 부르려고 가져온다.
import { telemetry } from './instrument.ts'
import { serviceMigrator } from './migrations.ts'
import { buildServer } from './server.ts'

const NAME = 'notes'
const SOURCES = [coreDbSource]
const COMMANDS = ['serve', 'migrate', 'migrate status', 'config check', 'config check --compose <서비스>', 'grant-app-login <로그인>']

function report(result: CheckResult): number {
  const { text, exitCode } = formatConfigCheck(result, schema)
  ;(exitCode === 0 ? process.stdout : process.stderr).write(text)
  return exitCode
}

async function run(args: string[]): Promise<number> {
  const command = args.join(' ') || 'serve'
  if (command === 'config check') return report(checkAppConfig(process.env))
  if (args.length === 4 && command.startsWith('config check --compose ')) {
    // 배포 전 검사. 합친 설정에는 시크릿이 있어 표준 입력으로만 받는다.
    const { env, unread } = composeEnvironment(await text(process.stdin), args[3]!)
    return report(checkAppConfig(env, unread))
  }
  const login = args.length === 2 && args[0] === 'grant-app-login' ? args[1] : undefined
  if (login === undefined && !['serve', 'migrate', 'migrate status'].includes(command)) {
    console.error(`사용법: ${NAME} [${COMMANDS.join(' | ')}]`)
    return 2
  }
  const config = readConfig(process.env, (message) => console.warn(`경고: ${message}`))
  // serve는 끊긴 연결을 앱 로거로 남기려고 풀을 따로 만든다.
  if (command === 'serve') return await serve(config)
  const handle = createDb(config)
  const service = serviceMigrator(handle.db)
  try {
    if (command === 'migrate') {
      await runMigrations({ pool: handle.pool, sources: SOURCES, service, log: console.log })
      return 0
    }
    if (login !== undefined) {
      // 주소에 비밀번호가 없을 때만 PGPASSWORD로 로그인을 만들고 맞춘다. 로그인마다 비밀번호가 따로인 설치는 건드리지 않는다.
      const password = new URL(config.DATABASE_URL).password === '' ? process.env.PGPASSWORD : undefined
      const grants = [{ tables: ['public.kysely_migration'], privileges: ['SELECT' as const] }]
      await grantAppLogin({ pool: handle.pool, login, password, grants })
      console.log(`DB 로그인 ${login}에 권한을 주었습니다.`)
      return 0
    }
    const status = await getMigrationStatus({ pool: handle.pool, sources: SOURCES, service })
    console.log(`DB 모드: ${(await getDbMode(handle.pool)) ?? '정해지지 않음(마이그레이션 전)'}`)
    console.log(`core 적용: ${status.applied.length}건`)
    console.log(`core 남은 파일: ${status.pending.length}건, 서비스 남은 마이그레이션: ${status.servicePending}건`)
    return 0
  } finally {
    await handle.close()
  }
}

async function serve(config: AppConfig): Promise<number> {
  const logger = createLogger({ level: config.LOG_LEVEL, format: config.LOG_FORMAT, name: NAME })
  const handle = createDb(config, {
    onError: (err) => logger.warn(`database connection lost: ${err.message}`),
    connectionTimeoutMs: 15_000,
  })
  const probe = createProbeDb(config)
  try {
    const service = serviceMigrator(handle.db)
    // 시작(마이그레이션 포함) 중에 온 종료 신호도 받아 둔다.
    const stopped = waitForSignal()
    if (config.MIGRATE_ON_START) {
      await runMigrations({ pool: handle.pool, sources: SOURCES, service, log: (line) => logger.info(line) })
    } else {
      await assertMigrationsApplied({ pool: handle.pool, sources: SOURCES, service, command: `${NAME} migrate` })
    }
    // 어느 DB 모드인지 시작 로그에 남긴다(ADR-0005 「RLS와 DB 역할」).
    const mode = await getDbMode(handle.pool)
    logger.info({ dbMode: mode }, `DB 모드: ${mode}`)
    const app = await buildServer({ config, probe: probe.pool, service, logger })
    try {
      await app.listen({ host: config.HOST, port: config.PORT })
      logger.info({ signal: await stopped }, '종료 신호를 받아 서버를 닫습니다')
    } finally {
      await app.close()
    }
    return 0
  } finally {
    await Promise.all([handle.close(), probe.close()])
  }
}

/** 첫 SIGTERM·SIGINT에서 둘 다 떼어, 두 번째 신호는 기본 동작(즉시 종료)으로 가게 한다. */
function waitForSignal(): Promise<NodeJS.Signals> {
  return new Promise((resolve) => {
    const onSignal = (signal: NodeJS.Signals) => {
      process.off('SIGTERM', onSignal)
      process.off('SIGINT', onSignal)
      resolve(signal)
    }
    process.on('SIGTERM', onSignal)
    process.on('SIGINT', onSignal)
  })
}

let code: number
try {
  code = await run(process.argv.slice(2))
} catch (e) {
  // 이 세 오류는 시크릿 원문 없이 고칠 방법을 담는다.
  const known = e instanceof ConfigError || e instanceof MigrationError || e instanceof MigrationPendingError
  console.error(known ? e.message : `오류: ${e instanceof Error ? e.message : String(e)}`)
  code = 1
}
await telemetry.shutdown()
process.exitCode = code
```

종료 코드는 성공 `0`, 설정·마이그레이션 오류 `1`, 알 수 없는 명령 `2`입니다. `grant-app-login`의 `grants`에는 `withTenant` 밖에서 쓰는 테이블(마이그레이션 기록, 로그인, 세션)만 적습니다. 종료 순서는 HTTP 서버 → DB 풀 → 텔레메트리입니다. `createDb().close()`는 모든 연결의 소켓이 닫힐 때까지 최대 2초 기다립니다. 컨테이너의 종료 유예 시간(Compose `stop_grace_period` 등)은 이보다 넉넉하게 두세요(ADR-0008 「패키지 구성」).

`createDb()`는 DB 연결이 서버 쪽에서 끊겨도(DB 재시작, 네트워크 끊김) 프로세스를 죽이지 않습니다. 쉬고 있던 연결과 트랜잭션·`pool.connect()`로 빌려 간 연결 모두 해당하며, 실행 중이던 쿼리만 실패합니다. 끊긴 연결은 버리고 다음 쿼리에서 새로 연결합니다. 오류는 연결마다 많아야 한 번 `onError`로 넘기고(`pool.query()` 실행 중에 끊기면 호출자에게만 갑니다), 넘기지 않으면 `console.error`에 한 줄을 씁니다(ADR-0008 「패키지 구성」). 이 동작과 `onError`는 `@sillplate/db` 0.1.1부터입니다. 0.1.0에는 둘째 인자가 없고, 연결이 끊기면 프로세스가 죽을 수 있습니다.

DB가 응답하지 않을 때 요청이 끝없이 기다리지 않게 하려면 `serve`의 풀에 시간 제한을 주세요. 기본은 제한이 없습니다.

```ts
const handle = createDb(config, { onError, connectionTimeoutMs: 15_000, queryTimeoutMs: 30_000 })
```

- `connectionTimeoutMs`를 짧게 잡으면 바쁜 컴퓨터에서 기다리면 될 요청이 실패합니다. 한 서비스가 5초에서 그런 일을 겪고 15초로 늘렸습니다. 화면이나 프록시의 요청 제한보다는 짧아야 합니다. 더 길면 답이 가기 전에 상대가 끊습니다. 제한에 걸린 요청은 위의 `mapError`로 503이 됩니다.
- `queryTimeoutMs`를 넘긴 질의는 서버가 취소합니다(오류 코드 `57014`). 서버가 답하지 않으면 1초 뒤 연결을 버립니다.
- `queryTimeoutMs`를 준 풀은 `runMigrations`가 거부합니다. `MIGRATE_ON_START`를 지원하면 마이그레이션용 `createDb(config)`를 따로 만들어 쓰고 닫으세요.
- 이 제한은 접속할 때 `statement_timeout`으로 보냅니다. PgBouncer를 거치면 `ignore_startup_parameters`나 풀러의 설정을 확인하세요.

로그의 오류에서는 행의 값이 빠집니다. PostgreSQL의 `detail`이나 질의의 매개변수에 고객의 데이터가 들어 있기 때문입니다(ADR-0003 「운영 로그 공통 규칙」). `createLogger`는 어떤 이름으로 실은 오류에든 이 규칙을 씁니다. 객체와 배열 안의 오류도 다섯 단계까지 찾습니다.

앱에 로거를 감싼 함수가 있으면 두 가지를 지키세요.

- **넘기기 전에 오류를 풀지 마세요.** `{ message, stack }`으로 바꾸면 로거는 오류인지 알 수 없어 값이 그대로 남습니다.
- **콘솔로 찍는 길에는 `safeError`를 부르세요.** 콘솔은 오류의 속성을 모두 찍습니다.

```ts
import { safeError } from '@sillplate/telemetry/error'

logger.error({ recordError: err }, '기록하지 못했습니다') // 풀지 않고 그대로
console.error('기록하지 못했습니다', safeError(err))
```

로그에 값이 남지 않는지 시험할 때는 두 오류를 함께 쓰세요. `22P02`(`SELECT 'x'::int`)는 문구에, `23514`(CHECK 위반)는 `detail`에 값이 있습니다. 하나만 쓰면 다른 자리로 새는 것을 놓칩니다.

### 서버를 하나만 돌려야 하면

작업 상태를 프로세스 안에 두거나 파일을 쓰는 서비스는 서버 둘이 함께 돌면 안 됩니다. `@sillplate/db/lock`의 잠금을 쓰세요. 둘 다 프로세스가 죽으면 풀립니다.

```ts
import { acquireServerLock, lockDirectory } from '@sillplate/db/lock'

// 폴더 하나를 한 프로세스만 쓴다(ADR-0010 「조직 폴더는 한 프로세스만 쓴다」).
const unlock = await lockDirectory(dataDir, { waitMs: 5_000 })

// DB 하나에 서버 하나. 풀의 연결 하나를 늘 쥔다.
const lock = await acquireServerLock(handle.pool, {
  key: 'notes:serve',
  onWaiting: () => logger.info('이전 서버가 끝나기를 기다립니다'),
  onTaken: () => process.kill(process.pid, 'SIGTERM'),
})
if (lock.held) startNextJob()
await lock.release() // 풀을 닫기 전에
```

- 둘 다 잡은 뒤에 돌아옵니다. 잡지 못해 던지면 먼저 연 DB를 닫고 끝내세요.
- 못 잡으면 `DirectoryLockedError`, `ServerLockedError`를 던집니다. 잠금을 받지 않는 파일 시스템이면 `LockUnsupportedError`이고, 그래도 뜰지는 서비스가 정합니다.
- `key`와 잠금 파일의 이름(`file`, 기본 `.lock`)은 배포한 뒤 바꾸지 마세요. 옛 버전과 새 버전이 서로를 모르게 됩니다.

## 빌드하고 실행하기

빌드하세요.

```bash
pnpm build
```

로컬 PostgreSQL을 띄우세요. 호스트 포트 `55432`는 예시입니다. 비어 있는 포트를 고르세요.

```bash
docker run -d --name notes-pg -e POSTGRES_PASSWORD=notes -e POSTGRES_DB=notes -p 55432:5432 postgres:16
```

필수 설정을 환경 변수로 주세요.

```bash
export PUBLIC_URL=http://localhost:3000
export DATABASE_URL=postgres://postgres:notes@localhost:55432/notes
export SECRET_ENCRYPTION_KEYS="k1:$(openssl rand -base64 32)"
```

설정을 확인하세요. 첫 줄이 `설정 정상`이고 `DATABASE_URL`과 `SECRET_ENCRYPTION_KEYS`는 `****`로 가려집니다.

```bash
pnpm start config check
```

마이그레이션을 적용하세요.

```bash
pnpm start migrate
```

```text
DB 모드: roles
적용: @sillplate/db 0001_core_foundation.sql
서비스 마이그레이션 실행: notes
```

`postgres` 슈퍼유저로 접속했으므로 DB 모드가 `roles`입니다. 역할을 만들 수 없는 사용자로 접속하면 `single`이 됩니다.

서버를 띄우고 다른 터미널에서 상태를 확인하세요.

```bash
pnpm start
```

```bash
curl http://localhost:3000/ready
```

```json
{"status":"ready","checks":{"db":"ok","migrations":"ok"}}
```

`/health`는 `{"status":"ok"}`, `/api/config`는 `public`으로 선언한 값(`deploymentMode`, `publicUrl`, `greeting`)을 냅니다. 서버는 Ctrl+C(SIGINT)로 닫힙니다.

끝나면 컨테이너를 지우세요.

```bash
docker rm -f notes-pg
```

## `.env.example` 생성

`.env.example`과 설정 문서는 스키마에서 생성하고, CI에서 저장소의 파일과 다르면 실패시킵니다(ADR-0004 「문서와 예시 파일 자동 생성」). `scripts/gen-env.ts`를 만드세요.

```ts
import { writeFileSync } from 'node:fs'
import { renderConfigDocs, renderEnvExample } from '@sillplate/config'
import { schema, serviceConfig } from '../src/config.ts'

writeFileSync(new URL('../.env.example', import.meta.url), renderEnvExample(schema))
writeFileSync(new URL('../docs/configuration.md', import.meta.url), renderConfigDocs(serviceConfig, 'notes 설정'))
```

`docs/` 디렉터리를 만든 뒤 생성하세요.

```bash
mkdir -p docs && pnpm gen
```

서비스 설정 문서에는 서비스 고유 변수만 싣고, core 공통 변수는 [core 공통 설정](configuration.md)을 링크하세요(ADR-0004 「문서와 예시 파일 자동 생성」). CI에서는 `pnpm gen` 뒤 `git status --porcelain`이 비어 있는지 검사합니다(`git diff`는 새로 생긴 생성물을 놓칩니다).

## 테스트

`@sillplate/testing`의 `startPostgres`가 Testcontainers로 PostgreSQL 16 컨테이너를 띄웁니다. 테스트 파일마다 한 번 띄우고, 테스트끼리 DB를 나눠야 하면 `createTestDatabase`로 임의 이름 DB를 만듭니다. Testcontainers 접속 사용자는 슈퍼유저라 DB 모드는 `roles`입니다.

`test/server.test.ts`를 만드세요. core 라우트와 함께, 다른 조직의 행이 보이지 않는지(ADR-0002 「테스트」) 확인합니다.

```ts
import { randomBytes, randomUUID } from 'node:crypto'
import { coreDbSource, createDb, getDbMode, runMigrations, withTenant } from '@sillplate/db'
import type { DbHandle } from '@sillplate/db'
import { createLogger } from '@sillplate/telemetry'
import { createTestDatabase, startPostgres } from '@sillplate/testing'
import type { FastifyInstance } from 'fastify'
import { sql } from 'kysely'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { readConfig } from '../src/config.ts'
import type { AppConfig } from '../src/config.ts'
import { serviceMigrator } from '../src/migrations.ts'
import { buildServer } from '../src/server.ts'

let server: Awaited<ReturnType<typeof startPostgres>>
let handle: DbHandle
let app: FastifyInstance
let config: AppConfig

beforeAll(async () => {
  server = await startPostgres()
  config = readConfig({
    PUBLIC_URL: 'https://notes.example.test',
    DATABASE_URL: await createTestDatabase(server.url),
    SECRET_ENCRYPTION_KEYS: `k1:${randomBytes(32).toString('base64')}`,
    LOG_LEVEL: 'warn',
  })
  handle = createDb(config)
  const service = serviceMigrator(handle.db)
  await runMigrations({ pool: handle.pool, sources: [coreDbSource], service })
  const logger = createLogger({ level: config.LOG_LEVEL, format: 'json', name: 'notes' })
  app = await buildServer({ config, probe: handle.pool, service, logger })
  await app.ready()
}, 180_000)

afterAll(async () => {
  await app?.close()
  await handle?.close()
  await server?.stop()
})

it('GET /ready is 200 after migrations', async () => {
  const res = await app.inject({ method: 'GET', url: '/ready' })
  expect(res.statusCode).toBe(200)
  expect(res.json()).toEqual({ status: 'ready', checks: { db: 'ok', migrations: 'ok' } })
})

it('GET /api/config exposes only public values', async () => {
  const res = await app.inject({ method: 'GET', url: '/api/config' })
  expect(res.json()).toEqual({ deploymentMode: 'selfhost', publicUrl: 'https://notes.example.test', greeting: 'hello' })
})

it('withTenant hides rows of another organization', async () => {
  const mode = await getDbMode(handle.pool)
  if (mode === null) throw new Error('마이그레이션이 DB 모드를 정하지 않았습니다.')
  const [orgA, orgB] = [randomUUID(), randomUUID()]
  const insert = sql`INSERT INTO note (id, org_id, body) VALUES (${randomUUID()}, ${orgA}, 'a')`
  await withTenant(handle.db, orgA, (trx) => insert.execute(trx), mode)
  const count = async (orgId: string) => {
    const res = await withTenant(handle.db, orgId, (trx) => sql<{ n: number }>`SELECT count(*)::int AS n FROM note`.execute(trx), mode)
    return res.rows[0]?.n
  }
  expect(await count(orgA)).toBe(1)
  expect(await count(orgB)).toBe(0)
})
```

Testcontainers의 로그인은 슈퍼유저라 RLS와 권한을 모두 무시합니다. `withTenant`를 빠뜨린 쿼리도 값을 내므로 위의 시험만으로는 드러나지 않습니다. 격리 시험은 `createTestAppLogin`이 만든 앱 로그인으로 돌리세요. 마이그레이션을 적용한 뒤에 부릅니다.

```ts
import { createTestAppLogin } from '@sillplate/testing'

it('reads tenant rows only through withTenant', async () => {
  const login = await createTestAppLogin(config.DATABASE_URL) // 슈퍼유저 URL, core 마이그레이션이 적용된 DB
  // 조직과 무관한 테이블은 서비스가 필요한 만큼 더 준다.
  await handle.pool.query(`GRANT SELECT ON public.kysely_migration TO ${login.role}`)
  const app = createDb({ ...config, DATABASE_URL: login.url })
  try {
    await expect(sql`SELECT * FROM note`.execute(app.db)).rejects.toThrow(/permission denied/)
  } finally {
    await app.close()
  }
})
```

라우트까지 시험하려면 서버를 이 `app.pool`로 만드세요. `withTenant`를 빠뜨린 라우트는 500이 됩니다.

### 격리가 빠진 곳 찾기

새 테이블에 RLS를, 새 라우트에 조직 확인을 빠뜨린 것은 기능 시험으로 드러나지 않습니다. 모두 훑는 시험을 하나씩 두세요. 문제가 없으면 빈 배열입니다.

```ts
import { findUnprotectedTables } from '@sillplate/testing'

it('every table has a tenant policy or is listed', async () => {
  const withoutOrg = ['kysely_migration', 'kysely_migration_lock']
  expect(await findUnprotectedTables(handle.pool, { withoutOrg })).toEqual([])
})
```

- `org_id`가 없는 테이블은 `withoutOrg`에, `org_id`가 있지만 조직을 정하기 전에 읽어야 해서 RLS를 걸지 않은 테이블은 `exempt`에 적습니다.

조직 라우트(`/api/v1/orgs/:orgSlug/…`)가 생기면 더하세요. 라우트마다 로그인 없이 401인지, 볼 수 없는 조직이면 404 `not_found`인지 봅니다.

```ts
import { findUnguardedOrgRoutes, recordRoutes } from '@sillplate/testing'

const routes = recordRoutes(app) // Fastify: 라우트를 등록하기 전에. Hono는 다 붙인 뒤 routesOf(app)
expect(
  await findUnguardedOrgRoutes({
    routes,
    request: async ({ method, path, signedIn }) => {
      const res = await app.inject({ method: method as 'GET', url: path, headers: signedIn ? session : {} })
      return { status: res.statusCode, body: res.json() }
    },
  }),
).toEqual([])
```

- 확인을 빠뜨린 쓰기 라우트는 실제로 실행됩니다. 버리는 DB에서 돌리세요.
- 경로의 나머지 매개변수는 UUID로 채웁니다. 다른 값이 필요하면 `fill: { noteId: '…' }`, 로그인 없이 여는 라우트는 `public: ['GET /api/v1/orgs/:orgSlug/files']`로 적습니다.

시험마다 마이그레이션을 돌려 느리면 마이그레이션한 DB 하나를 본으로 두고 `createTestDatabase(server.url, { template: '<본의 이름>' })`으로 본뜨세요. 본에 붙은 연결을 먼저 닫아야 합니다.

테스트를 돌리세요. 출력에서 실행된 파일과 테스트 개수를 확인하세요. 0개 실행은 통과가 아닙니다.

```bash
pnpm test
```

> [!WARNING]
> colima처럼 `/var/run/docker.sock`이 없는 Docker 환경에서는 Testcontainers가 Docker를 찾지 못합니다. `DOCKER_HOST`를 그 환경의 소켓으로 주고 `TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE=/var/run/docker.sock`을 함께 주세요. colima 예:
>
> ```bash
> DOCKER_HOST=unix://$HOME/.colima/default/docker.sock TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE=/var/run/docker.sock pnpm test
> ```

## 컨테이너 이미지

배포 템플릿은 이미지가 `templates/README.md` 「이미지가 지켜야 할 약속」을 지킨다고 가정합니다. 위 CLI는 그 명령을 내고, 아래 `Dockerfile`은 진입점·포트·실행 사용자를 맞춥니다. pnpm 판은 로컬 `pnpm --version`과 같게 두세요.

```dockerfile
FROM node:24-slim AS build
RUN npm install -g pnpm@10.33.0
WORKDIR /app
COPY package.json pnpm-lock.yaml .pnpmfile.cjs ./
RUN pnpm install --frozen-lockfile
COPY tsconfig.json ./
COPY src ./src
RUN pnpm build
RUN pnpm prune --prod

FROM node:24-slim
ENV NODE_ENV=production
WORKDIR /app
# 파일은 root 소유로 두고 node 사용자로 실행해 앱이 자기 코드를 고칠 수 없게 한다.
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
USER node
EXPOSE 3000
# 모든 명령(serve, migrate, config check)이 텔레메트리 훅을 먼저 건다.
ENTRYPOINT ["node", "--import", "./dist/instrument.js", "./dist/cli.js"]
CMD ["serve"]
```

`.dockerignore`에 `node_modules`와 `dist`를 넣어 로컬 설치본이 빌드 컨텍스트에 섞이지 않게 하세요.

```text
node_modules
dist
```

이미지를 빌드하세요.

```bash
docker build -t notes:local .
```

## 배포 템플릿

sillplate 저장소의 `templates/service/`를 서비스 저장소에 복사합니다. 각 템플릿의 쓰임과 둘 자리는 [templates/README.md](../../templates/README.md)에 있습니다.

| 템플릿 | 복사할 때 | 고칠 것 |
| --- | --- | --- |
| `service/compose/compose.yaml` → `deploy/compose/` | 셀프호스트 사용자에게 Compose를 줄 때 | DB 로그인 `service_app`과 네트워크 이름 `service-db`를 서비스 이름으로 바꿉니다. 가장 오래 걸리는 요청이 30초를 넘으면 `stop_grace_period`를 늘립니다. 이미지는 `SERVICE_IMAGE`, 호스트 포트는 `SERVICE_HOST_PORT`로 받습니다 |
| `service/compose/preflight.sh` → `deploy/compose/` | 위 파일과 함께 | 없음 |
| `service/compose/compose.external-db.yaml` → `deploy/compose/` | 이미 있는 PostgreSQL에 붙을 때. 위 파일 대신 씁니다 | `.env`의 `DATABASE_URL` |
| `service/helm/` → `deploy/helm/` | Kubernetes로 배포할 때 | `values.yaml`의 `image.repository`, `env`, `secrets.existingSecret`. `Chart.yaml`의 이름과 `appVersion` |
| `service/ci/ci.yml` → `.github/workflows/ci.yml` | 저장소를 만들 때 | `image` 잡의 `file`(Dockerfile 위치). 템플릿은 `pnpm lint`·`pnpm fmt:check`·`pnpm typecheck`·`pnpm test` 스크립트와 `mise.toml`을 가정합니다 |

이 가이드의 `package.json`에는 `lint`·`fmt:check` 스크립트가 없습니다. 린터·포매터를 더하거나 CI의 `lint` 잡을 지우세요. CI의 `jdx/mise-action`이 Node.js와 pnpm을 설치하도록 저장소 루트에 `mise.toml`을 만들어 Node.js 24와 `Dockerfile`의 pnpm 판을 고정하세요.

```toml
[tools]
node = "24"
"npm:pnpm" = "10.33.0"
```

Compose 템플릿은 같은 폴더의 `.env`를 앱에 넣습니다. `.env.example`을 복사해 `PUBLIC_URL`과 `SECRET_ENCRYPTION_KEYS`를 채우세요. `DATABASE_URL`은 템플릿이 덮어씁니다. 이미 있는 PostgreSQL을 쓰려면 `compose.external-db.yaml`을 쓰세요. 그 파일은 `.env`의 `DATABASE_URL`을 그대로 씁니다.

```bash
cp .env.example deploy/compose/.env
```

```bash
cd deploy/compose
SERVICE_IMAGE=notes:local POSTGRES_PASSWORD=<비밀번호> docker compose up -d --wait
```

`migrate`와 `grant`가 한 번씩 돌고 끝난 뒤 `app`이 권한이 적은 DB 로그인으로 뜹니다. `curl http://localhost:3000/ready`로 확인하세요. 끝나면 같은 디렉터리에서 볼륨까지 지우세요.

```bash
SERVICE_IMAGE=notes:local POSTGRES_PASSWORD=<비밀번호> docker compose down -v
```

### 올리기 전에 검사하기

`docker compose up`은 옛 서버를 먼저 내립니다. 새 버전이 설정 때문에 뜨지 못하면 이미 멈춘 뒤입니다. 옛 서버를 켜 둔 채 먼저 검사하세요. `.env`와 override 파일까지 합친 설정을 새 이미지로 봅니다.

```bash
export SERVICE_IMAGE=notes:local POSTGRES_PASSWORD=<비밀번호>
sh preflight.sh && docker compose up -d --wait
```

`up`에 `-f`나 `-p`를 주면 `preflight.sh`에도 같은 것을 주세요. 자세한 것은 [templates/README.md](../../templates/README.md) 「올리기 전에 검사하기」에 있습니다.

## 백업과 복원

`pg_dump`는 역할을 담지 않습니다. `roles` 모드의 덤프를 새 서버에 복원하려면 역할을 먼저 만드세요. 없으면 `role "app_owner" does not exist`로 실패합니다. 슈퍼유저로 실행합니다.

```sql
CREATE ROLE app_owner NOLOGIN;
CREATE ROLE app_user NOLOGIN;
CREATE ROLE app_system NOLOGIN BYPASSRLS;
GRANT app_owner, app_user, app_system TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
-- 앱 전용 로그인을 썼으면 같은 이름으로 만든다.
CREATE ROLE notes_app LOGIN PASSWORD '<비밀번호>';
```

```bash
pg_restore --exit-on-error -d notes notes.dump
```

앱 전용 로그인을 썼으면 복원한 뒤 `SELECT core.grant_app_login('notes_app')`을 다시 부르세요. Compose 템플릿에서는 `grant`가 합니다. 테이블 권한은 덤프에 있지만 역할끼리의 관계는 없습니다.

> [!WARNING]
> `single` 모드에서는 DB 로그인도 RLS를 따르므로 `pg_dump`가 `query would be affected by row-level security policy`로 실패합니다. 아래처럼 시스템 우회를 켜고 뜨세요. `--enable-row-security`만 주면 **행이 빠진 덤프가 오류 없이 만들어집니다.** 뜬 뒤 행 수를 확인하세요.
>
> ```bash
> PGOPTIONS='-c app.system=on' pg_dump --enable-row-security -Fc -f notes.dump "$DATABASE_URL"
> ```

내보낸 데이터를 다른 설치로 가져올 때는 `org_id`를 새 조직의 ID로 다시 매기고, 파일을 쓰는 서비스는 조직 폴더를 한 프로세스만 쓰게 하세요([ADR-0010](../adr/0010-adopting-existing-services.md) 「데이터를 옮길 때」).

## 서비스가 지켜야 할 설계 규칙

아래는 ADR이 서비스에 요구하는 것의 요약입니다. 요약과 ADR이 다르면 ADR이 우선합니다. 「core 제공」은 지금 배포된 패키지에 있는 것입니다.

| ADR | 서비스가 할 일 | core 제공 |
| --- | --- | --- |
| [ADR-0002 테넌트·권한](../adr/0002-tenant-and-permission-model.md) | 테넌트는 조직이고 앱 DB 안에서는 `org_id`로 식별합니다. 테넌트 테이블은 `org_id uuid NOT NULL`을 갖고 인덱스·고유 제약을 `org_id`로 시작합니다. 테넌트 데이터는 `withTenant`로만 접근합니다. 서비스 권한은 `resource:action` 이름으로 서비스가 정의합니다 | `withTenant`, `withSystem`, `core.enable_tenant_rls()`, `core.grant_tenant_access()`, `core.grant_app_login()`, `withTenantClient`, `withAllOrgs`, `grantAppLogin`, `findUnprotectedTables`, `findUnguardedOrgRoutes`, `DEFAULT_ORG_ID`, `DEFAULT_ORG_SLUG` |
| [ADR-0003 이벤트·감사 로그](../adr/0003-events-and-audit-log.md) | 이벤트 이름은 `<resource>.<과거형 동사>`입니다. 감사 로그는 상태 변경과 같은 트랜잭션에서 남깁니다. 로그에 비밀번호·토큰·고객 데이터 본문을 남기지 않습니다 | `createLogger`의 인증 헤더·쿠키·`password`·`secret` 마스킹, 오류에 섞인 값 빼기, `safeError` |
| [ADR-0004 설정](../adr/0004-configuration.md) | 서비스 변수는 `<서비스>_` 접두어를 씁니다. 앱 코드는 `process.env`를 읽지 않습니다. 시크릿은 `secret: true`로 선언합니다. `.env.example`을 스키마에서 생성합니다. 프론트엔드는 빌드 시점 값 대신 `GET /api/config`를 씁니다 | `loadConfig`, `checkConfig`, `formatConfigCheck`, `_FILE`, `renamed`, `extendFragment`, `composeEnvironment`, 생성 함수, `createSecretBox` |
| [ADR-0005 마이그레이션](../adr/0005-db-migrations.md) | core 마이그레이션 뒤에 서비스 마이그레이션을 돌립니다. 서비스 도구는 `public`만 관리하고 `core`를 고치지 않습니다. 앞으로만 진행하고, 릴리스 N의 스키마는 N-1 코드와 호환되게 두 단계로 바꿉니다 | `runMigrations`(서비스 훅), `getMigrationStatus`, `assertMigrationsApplied` |
| [ADR-0006 API·오류](../adr/0006-api-and-errors.md) | 공개 API는 `/api/v1/...`, `camelCase` 필드, RFC 9457 오류와 고정 `code`를 씁니다. 다른 조직의 리소스는 404로 답합니다. 예약 경로와 겹치는 라우트를 만들지 않습니다 | `registerCore`, `HttpProblem`, `problems`, `mapError`, `databaseFailure`, `clientAddress`, 요청 ID 처리 |
| [ADR-0007 인증](../adr/0007-authentication-methods.md), [ADR-0011 첫 설정과 로그인](../adr/0011-first-setup-and-sign-in.md) | 서비스가 환경 변수 관리자 토큰 같은 자체 로그인을 만들지 않습니다. 사람은 세션 쿠키로, 기계는 토큰으로 들어옵니다 | `createAuth`, `registerAuth`, `mountAuth`, `sessionOf`, `adoptAccounts`, `runAuthCommand`, `authConfig`, `authSource`, `authGrants`, `checkSetupContract` |

`config check`·`migrate`·`migrate status`를 CLI로 내는 것은 ADR-0004 「검증」과 ADR-0005 「실행 방식」의 요구이고, 위 CLI는 그 명령을 냅니다. DB 모드는 `serve` 시작 로그와 `migrate status`에 나옵니다. ADR-0005 「RLS와 DB 역할」은 `config check`에도 모드를 표시하라고 합니다. 위 CLI의 `config check`는 DB에 접속하지 않으므로, 모드까지 보이려면 기준 앱 `examples/reference-app/src/cli.ts`의 `probeDbMode`처럼 짧은 연결로 `getDbMode`를 부르세요.

## 버전 업그레이드

`@sillplate/*`는 아직 0.x입니다(ADR-0001 「결정」의 릴리스 행). SemVer에서 0.x는 공개 API가 안정되지 않은 단계라, minor가 오를 때 깨지는 변경이 들어갈 수 있습니다. `pnpm add`가 남기는 `^0.1.0`은 `0.1.x` 안에서만 올라가므로 minor 업그레이드는 직접 고릅니다.

업그레이드할 때는 다음 순서를 따르세요.

1. 패키지마다 `CHANGELOG.md`를 읽으세요. 올리기 전에는 GitHub 저장소의 `packages/<패키지>/CHANGELOG.md`를, 설치한 뒤에는 `node_modules/@sillplate/<패키지>/CHANGELOG.md`를 봅니다.
2. `@sillplate/*`를 모두 함께 최신으로 올리세요. 버전 번호는 패키지마다 다르므로 한 번호로 맞추지 않습니다. `--latest`는 `package.json`의 범위를 넘어 minor도 올립니다.

   ```bash
   pnpm up --latest "@sillplate/*"
   pnpm why @sillplate/config   # 한 벌인지 확인
   ```

3. 타입 검사와 테스트를 돌리세요.
4. `<서비스> migrate status`로 새 core 마이그레이션이 있는지 보세요. 있으면 배포 때 `migrate` 단계가 먼저 돌아야 앱이 시작합니다.

## 아직 core가 제공하지 않는 것

ADR에는 정해져 있지만 지금 배포된 패키지에는 아직 없는 것입니다. 이것들을 서비스가 먼저 만들면 나중에 core와 갈라집니다.

- 이메일과 외부 계정 로그인, 가입과 초대(ADR-0007).
- 로그인 화면의 모양. 상태와 요청은 `@sillplate/auth/react`에 있습니다.
- 조직 여럿: 표(`core.organization`, `core.member`)는 `@sillplate/auth`에 있지만 만들고 초대하는 기능이 없습니다. 그때까지 기본 조직 하나(`DEFAULT_ORG_ID`, `DEFAULT_ORG_SLUG`)를 쓰고, 주소의 `{orgSlug}`는 `default`만 받습니다(ADR-0010 「기본 조직」).
- 공통 API 토큰 표(`api-tokens`). 토큰은 서비스가 갖습니다.
- 권한 확인 `authorize()`와 entitlements `allows()`(ADR-0002).
- 감사 로그 `record()`, 도메인 이벤트·아웃박스, 고객 웹훅(ADR-0003).
- 작업 큐(pg-boss), 오브젝트 스토리지 도우미, `registerTenantData`(ADR-0002 「DB 밖의 데이터와 core 공통 요구 사항」).
- 커서 페이지네이션, 멱등 키, ETag, 요청 한도 미들웨어, OpenAPI 생성(ADR-0006).
- 비밀값 재암호화 명령. `needsRotation` 판별까지만 있습니다(ADR-0008 「DB 비밀값 암호문 형식」).
- `process.env` 직접 읽기와 `app.system` 설정을 막는 린트 규칙.

## 다음에 읽을 문서

- [core 공통 설정](configuration.md)
- [전체 가이드](saas-guidelines.md)
- [ADR 목록](../adr/)
