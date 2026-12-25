# ADR-0008 0단계 구현 결정

- 상태: **결정됨** (2026-12-08, 2026-12-11 DCO 검사 범위 개정·DB 풀 연결 끊김 오류 처리 추가, 2026-12-25 모르는 마이그레이션의 처리·역할 만들기 잠금·앱 로그인 개정, DB 풀의 시간 제한 추가, 2026-12-26 준비 확인 전용 풀·`withTenantClient`·서브패스 추가)
- 날짜: 2026-12-08 (개정 2026-12-11, 2026-12-25, 2026-12-26)
- 관련: saas-guidelines 「구현 로드맵」의 0단계, ADR-0001(기술 스택), ADR-0004(설정), ADR-0005(DB 마이그레이션), ADR-0006(API와 오류), ADR-0002(「행 수준 보안(RLS)」)

## 1. 맥락

- ADR-0001~0007은 방향과 규칙을 정했지만, 0단계 구현에서 코드 모양을 정해야 하는 항목이 남았다. 패키지 경계, 설정 메타데이터를 붙이는 방법, 암호문 형식, 마이그레이션 파일 규칙, DB 모드, 요청 ID 규칙이다.
- 이 항목들은 한 번 공개하면 바꾸기 어렵다(암호문 형식, 마이그레이션 기록 테이블 열, 파일 이름 규칙). 구현 전에 한곳에 적어 둔다.

## 2. 결정

### 2.1 패키지 구성

| 패키지 | 역할 |
|---|---|
| `@sillplate/config` | 설정 스키마·`loadConfig`·비밀값 암호화 |
| `@sillplate/db` | Kysely 연결, 마이그레이션 실행기, DB 모드, RLS 도우미 |
| `@sillplate/http` | 프레임워크 중립 핸들러(`/health`, `/ready`, `/api/config`), 오류 본문, 요청 ID. 어댑터는 서브패스 `@sillplate/http/fastify`, `@sillplate/http/hono`로 낸다 |
| `@sillplate/telemetry` | pino 로그와 OpenTelemetry |
| `@sillplate/testing` | 테스트 도우미(Testcontainers Postgres, 테스트 DB 생성) |

- `@sillplate/db/lock`(폴더와 서버의 잠금)과 `@sillplate/telemetry/error`(`safeError`)도 서브패스다. 앞의 것은 쓰지 않는 앱이 `node:sqlite`를 불러오지 않게, 뒤의 것은 CLI가 pino를 불러오지 않게 나눈다.
- 어댑터를 별도 패키지로 나누지 않는다. Fastify와 Hono는 선택 peer 의존성으로 둔다.
- 각 패키지 `exports`는 소스 조건 `@sillplate/source`(`./src/index.ts`)를 갖고, 배포용은 `default`(`./dist/index.js`)와 `types`로 둔다. `tsconfig.base.json`의 `customConditions`와 Vitest `resolve.conditions`가 같은 조건을 써서 빌드 없이 소스를 본다.
- DCO는 DCO GitHub App이 PR의 외부 기여자 커밋을 검사한다(가이드 기준). 저장소 멤버의 커밋은 검사하지 않는다(`.github/dco.yml`의 `members: false`). 1인 저장소라 멤버 서명이 보장하는 것이 없어서다. 외부 멤버가 생기면 다시 판단한다. 저장소에는 별도 DCO 워크플로를 두지 않는다.
- DB 풀 종료(`createDb().close()`)는 소켓이 닫힐 때까지 최대 2초 기다리고, 넘으면 남은 소켓을 끊는다. reference-app의 compose `stop_grace_period`(10s) 안에서 서버 close와 텔레메트리 정리 몫을 남기기 위한 값이다.
- `createDb()`는 풀의 연결이 서버 쪽에서 끊긴 오류(DB 재시작, `pg_terminate_backend`, 네트워크 끊김)를 항상 받는다. 쉬고 있던 연결은 pg-pool이 풀의 `'error'`로 다시 내고, 빌려 간 연결(Kysely 트랜잭션, `pool.connect()`)은 클라이언트의 `'error'`로만 오므로 빌려 준 동안(`'acquire'`~`'release'`) 클라이언트에 직접 리스너를 단다. 리스너가 없으면 처리되지 않은 오류로 프로세스가 죽기 때문이다.
  - 오류는 `createDb(cfg, { onError })`의 콜백으로 연결마다 많아야 한 번 넘기고(`pool.query()` 실행 중에 끊기면 호출자에게만 간다), 없으면 `console.error`에 오류 코드와 메시지만 한 줄로 쓴다(`@sillplate/telemetry`의 `onError`와 같은 모양). 넘기기 전에 pg-pool이 붙이는 `client` 속성을 뗀다. 소유 속성을 모두 도는 직렬화기가 연결 설정의 비밀번호까지 쓰지 않게 하기 위해서다.
  - 실행 중이던 쿼리의 실패는 이것과 별개로 호출자에게 간다. 끊긴 연결은 풀이 버리고(빌려 간 것은 돌려받을 때) 다음 쿼리가 새로 연결하므로 복구 동작은 두지 않는다.
  - `@sillplate/testing`의 `createTestPool`도 같은 오류를 받아 `console.error`에 한 줄 쓴다.
- `createDb()`의 시간 제한은 기본으로 두지 않는다(0.1.x와 같다). `connectionTimeoutMs`와 `queryTimeoutMs`를 줄 때만 건다. 코드의 선택지이고 환경 변수로 열지 않는다. 알맞은 값이 서비스의 가장 느린 쿼리에 달려 있어 운영자가 고를 값이 아니기 때문이다.
  - `queryTimeoutMs`는 서버의 `statement_timeout`으로 먼저 취소하고, 서버가 1초 더 답하지 않으면 클라이언트가 포기하며 연결을 끊는다. pg의 `query_timeout`만 쓰면 멈춘 질의가 남은 연결이 트랜잭션이 열린 채 풀로 돌아간다.
  - `queryTimeoutMs`를 준 풀로 `runMigrations`를 부르면 `MigrationError`다.
- `/ready`는 요청의 풀을 쓰지 않고 `createProbeDb()`의 풀을 쓴다. 요청의 풀이 가득 찬 것은 바쁜 것이지 준비되지 않은 것이 아니다. 연결 2개, 연결 1초, 질의 1.5초로 `/ready`의 상한(2초) 안에 답이 난다. 질의는 클라이언트가 끊는다. `statement_timeout`은 접속할 때 보내는 값이라 받지 않는 커넥션 풀러 뒤에서 `/ready`가 늘 503이 되기 때문이다.

### 2.2 설정 메타데이터 (ADR-0004 보강)

- 환경 변수 메타데이터(`description`, `secret`, `public`, `example`, `aliases`, `selfhostDefault`)는 Zod 4 레지스트리(`z.registry<EnvMeta>()`)에 등록한다. 스키마를 감싸는 `env(schema, meta)`가 등록하고 같은 인스턴스를 돌려준다.
- `env()`는 `.default()`·`.optional()`을 모두 붙인 **마지막에** 호출한다. 레지스트리는 스키마 인스턴스에 묶이므로, 나중에 한 번 더 감싸면 메타데이터가 사라진다.
- `.env.example`, 설정 문서, 공개 설정(`/api/config`), 가림(secret) 처리는 모두 이 레지스트리에서 생성한다. 스키마와 문서가 갈라지지 않는다.
- `description`은 한국어 한 줄이다.
- `public`은 `/api/config`에 내보낼 camelCase 키 이름(문자열)이다.

### 2.3 DB 비밀값 암호문 형식 (`SECRET_ENCRYPTION_KEYS`)

- 형식: `sb1:<keyId>:<base64url(iv ‖ ciphertext ‖ tag)>`
  - `sb1`은 형식 버전이다. 알고리즘은 AES-256-GCM, iv 12바이트(매번 `randomBytes`), tag 16바이트.
  - `keyId`는 `[A-Za-z0-9_-]{1,32}`. 키는 base64 디코딩 길이 정확히 32바이트.
  - `SECRET_ENCRYPTION_KEYS`는 `id:base64` 쉼표 목록이고 **첫 항목이 새 암호화에 쓰는 키**다. 나머지는 복호화 전용이다.
- `aad`로 어느 컬럼의 값인지 묶는다(예: `webhook_endpoint.secret`). 다른 `aad`로는 복호화되지 않는다.
- 오류(`SecretBoxError`)와 키 검증 실패 메시지에는 키와 암호문 원문을 넣지 않는다.
- 재암호화 명령(`needsRotation`인 값을 새 키로 다시 쓰는 일)은 암호화 값을 담는 테이블이 생기는 **1단계 이후로 미룬다.** 0단계는 `needsRotation` 판별까지만 제공한다.

### 2.4 마이그레이션 파일과 메이저 규칙 (ADR-0005 보강)

- 파일 이름은 `NNNN_<설명>.sql`이다. 4자리, 패키지 안에서 1부터 이어진다. 다른 이름은 `MigrationError`.
- 첫 줄이 `-- sillplate:no-transaction`이면 트랜잭션 없이 실행한다(`CREATE INDEX CONCURRENTLY` 등). 그 밖에는 파일 하나가 트랜잭션 하나이며 기록 행 삽입도 같은 트랜잭션이다.
- 체크섬은 파일 바이트의 sha256 hex다. 적용된 파일의 체크섬이 다르면 `MigrationError`로 멈춘다. 적용 기록이 있는데 파일이 없으면 실행기(`runMigrations`)만 `MigrationError`로 멈추고, 상태 확인과 앱 시작은 받아들인다(ADR-0005 「앞 버전의 앱과 새 스키마」).
- `-- sillplate:no-transaction` 파일은 문장 하나만 담고 멱등하게 쓴다(`IF NOT EXISTS` 등). SQL 실행과 기록 행 삽입이 한 트랜잭션이 아니어서, 사이에 멈추면 다음 실행이 같은 파일을 다시 실행한다.
- 기록 테이블 `core.schema_migrations`의 열: `package text`, `major int`, `version int`, `name text`, `checksum text`, `applied_at timestamptz DEFAULT now()`. 기본 키는 `(package, major, version)`. 실행기가 먼저 멱등하게 만든다.
- 메이저 규칙: DB에 기록된 그 패키지의 최대 major를 M이라 한다.
  - 기록이 없으면 모든 파일을 실행한다.
  - `source.major === M`이면 남은 파일을 실행한다.
  - `source.major === M + 1`이면 소스에 `requires`(`{ major, version }`)가 있어야 하고 DB의 M 메이저 최대 version이 그 이상이어야 한다. 그러면 `version <= baseline`인 파일은 실행하지 않고 기록만 남긴 뒤 나머지를 실행한다.
  - `source.major > M + 1`이면 건너뛸 수 없다는 `MigrationError`.
  - 지금은 모든 패키지가 0.x이므로 `major: 0`이다.
- 동시 실행 방지: 전용 연결에서 세션 어드바이저리 잠금 `pg_advisory_lock(7020251208)`을 잡고 `finally`에서 푼다. 이 상수는 바꾸지 않는다. 같은 DB에 컨테이너가 동시에 시작하면 한쪽만 적용하고 다른 쪽은 기다렸다가 "적용할 것 없음"으로 끝난다.
- 실행 순서는 core 소스 배열 순서이고, 그 뒤에 서비스 마이그레이터(`service.migrate()`)가 돈다.

### 2.5 DB 모드 (ADR-0005·ADR-0002 보강)

ADR-0005 「RLS와 DB 역할」과 ADR-0002 「행 수준 보안(RLS)」을 보강한다.

- 모드는 둘이다.
  - `roles`: 역할을 만들 수 있는 연결(슈퍼유저 등)일 때. NOLOGIN 역할 `app_owner`, `app_user`, `app_system`(`BYPASSRLS`)을 만든다.
  - `single`: 역할을 만들 수 없는 관리형 DB 등. 역할 없이 한 사용자로 동작한다.
- 판정은 core 마이그레이션을 적용하기 **전에** 한 번 한다. 결과는 `core.db_mode`(한 행)에 기록하고 **한 번 정하면 바꾸지 않는다.**
- 역할은 서버 전체에 하나인데 어드바이저리 잠금은 DB마다 따로다. 한 서버의 여러 DB가 동시에 처음 실행되면 `CREATE ROLE`과 `GRANT`가 부딪치므로, 역할을 만드는 트랜잭션이 모든 DB가 함께 쓰는 카탈로그 `pg_authid`를 `SHARE ROW EXCLUSIVE`로 잠근다. 로그인을 비롯한 읽기는 막지 않는다.
- `app.system` 우회 설정은 `single` 모드에서만 정책에 들어간다. `roles` 모드에서는 `app_system` 역할이 RLS를 우회하므로 정책에 우회 조건이 없다. 패키지 밖에서 `app.system`을 직접 설정하지 않는다.
- `roles` 모드에서 마이그레이션 실행 중에는 `SET ROLE app_owner`로 객체를 만들어 소유자를 `app_owner`로 통일한다.
  - `SET ROLE app_owner`는 잠금 연결에서 core 파일을 실행할 때만 쓴다. 서비스 훅(`service.migrate`)은 풀의 다른 연결에서 로그인 사용자로 돌므로 서비스 객체의 소유자는 로그인 사용자다. 그래도 `FORCE ROW LEVEL SECURITY` 때문에 RLS를 따르고, `core.enable_tenant_rls`의 GRANT는 테이블 소유자 권한으로 실행된다.
  - 스키마 `core`와 `core.schema_migrations`·`core.db_mode`는 모드를 정하기 전에 로그인 사용자가 만들므로 로그인 사용자 소유다. `ensureDbMode`가 기록 테이블까지 먼저 만들고(호출 순서와 무관), `roles` 모드를 정할 때 `app_owner`에 `core` 스키마 `CREATE`와 `USAGE`(USAGE에만 GRANT OPTION — 0001이 `app_user`·`app_system`에 USAGE를 주기 위해), `core.schema_migrations`에 `SELECT, INSERT`, `core.db_mode`에 `SELECT`를 준다. 기록 행은 core 파일과 같은 트랜잭션에서 `app_owner`로 넣는다.
  - `app_owner`는 `public`에 객체를 만들 권한이 없다. core 객체는 `core` 스키마에 둔다(ADR-0005 「Postgres 스키마 분리」).
- 역할 판정은 보수적으로 한다. 현재 사용자가 슈퍼유저면 없는 역할을 만들고 세 역할을 `WITH INHERIT TRUE, SET TRUE`로 받는다. 슈퍼유저가 아니면 세 역할이 이미 있고 모두 `SET ROLE`할 수 있을 때만 `roles`다(PG16부터 CREATEROLE 사용자는 BYPASSRLS 역할을 만들 수 없다). `roles` 모드에서는 실행할 때마다 `app_user`에 SUPERUSER·BYPASSRLS가 없고 `app_system`에 BYPASSRLS가 있는지 확인한다.
- `core.enable_tenant_rls(regclass)`는 `ENABLE`·`FORCE ROW LEVEL SECURITY`와 정책 `tenant_isolation`을 만들고 두 번 불러도 오류가 없다(정책은 `DROP POLICY IF EXISTS` 후 생성). 조직이 설정되지 않으면 아무 행도 보이지 않는다(fail closed).
- 정책 식은 `org_id = NULLIF(current_setting('app.org_id', true), '')::uuid`다. `set_config(..., true)`로 설정한 값은 트랜잭션이 끝나면 미설정(NULL)이 아니라 빈 문자열로 남아, 같은 연결의 다음 트랜잭션에서 `::uuid` 변환이 오류를 낸다. 빈 문자열을 NULL로 바꿔 아무 행도 보이지 않게 한다(ADR-0002 「행 수준 보안(RLS)」의 식을 이렇게 보강한다).
- `roles` 모드의 `core.enable_tenant_rls`는 테이블 권한과 함께 테이블 열에 묶인 시퀀스(serial·identity)의 `USAGE`도 `app_user`·`app_system`에 준다.
- `roles` 모드에서 `core.enable_tenant_rls`를 거치지 않은 테이블은 `app_user`·`app_system`이 읽을 수 없다. RLS를 켜기 전에 권한만 줄 때와 조직과 무관한 테이블을 열 단위로 열 때는 ADR-0010 「데이터가 있는 테이블을 바꾸는 순서」를 따른다. 앱을 슈퍼유저가 아닌 로그인으로 띄우는 법은 ADR-0010 「앱 전용 DB 로그인」에 있다.
- `withTenant`·`withSystem`은 바뀐 역할(roles) 또는 로그인 사용자(single)가 SUPERUSER·BYPASSRLS이면 트랜잭션을 롤백하고 거부한다. 슈퍼유저 로그인으로 roles DB에 `single`을 넘기는 실수가 모든 조직을 여는 일을 막는다. single 모드의 시스템 작업도 우회 속성이 아니라 정책의 `app.system` 조건으로만 우회한다. roles 모드의 `withSystem`은 `app_system`(BYPASSRLS)이 설계이므로 확인하지 않는다.
- Kysely가 아닌 도구는 `withTenantClient`·`withSystemClient`로 `pg` 연결을 받아 쓴다. 역할과 `app.org_id`를 정하는 코드는 `withTenant`와 하나다. 두 벌로 갈라지면 격리가 갈라진다. `COMMIT`이나 `ROLLBACK`이 실패한 연결은 풀에 돌려주지 않는다. 격리 수준은 `BEGIN`에 싣는다(질의를 하나라도 한 뒤에는 바꿀 수 없다).
- `withTenant`는 실수를 막는 장치이지 샌드박스가 아니다. 콜백 안의 코드가 `RESET ROLE`이나 `set_config`로 벗어날 수 있으므로, 1단계 린트 규칙은 `app.system`뿐 아니라 `SET ROLE`·`RESET ROLE`도 패키지 밖에서 막는다.

### 2.6 요청 ID 규칙 (ADR-0006 보강)

- 들어온 `X-Request-Id`가 `^[A-Za-z0-9._-]{1,128}$`이면 그대로 쓴다.
- 그렇지 않으면(길이 초과, 줄바꿈·제어 문자·공백 포함 등) 원문을 반사하지 않고 새 UUIDv7을 만든다. 로그 주입과 헤더 분리 공격을 막기 위해서다.
- Fastify에서는 `Fastify({ ...fastifyRequestIdOptions })`(`@sillplate/http/fastify`)로 앱을 만든다. 이 옵션이 `genReqId`로 같은 규칙을 적용해 로그의 `reqId`와 응답 헤더가 같아진다. Fastify의 `requestIdHeader` 옵션은 원문을 검증 없이 반사하므로 쓰지 않는다. 옵션 없이 만든 앱도 응답 헤더·본문의 ID는 검증하지만 로그의 `reqId`와 달라질 수 있어 `registerCore`가 한 번 경고한다.

### 2.7 텔레메트리 시작과 OpenTelemetry 버전

- 앱은 `node --import ./dist/instrument.js`로 띄운다. `instrument.ts`는 최상위 `await startTelemetry(...)`를 하고, `startTelemetry`는 pino 등 계측 대상을 끌어오지 않는 `@sillplate/telemetry/otel`에서 가져온다(루트에서도 다시 내보내지만 그쪽은 pino를 불러온다). `startTelemetry`는 켜질 때 import-in-the-middle 훅을 등록한 뒤 SDK를 동적으로 불러오고, 꺼질 때(endpoint·processor 없음, `disabled`)는 아무것도 로드하지 않는다.
- `instrument.ts`가 읽는 설정(`OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_SERVICE_NAME`)도 pino를 끌어오지 않는 `@sillplate/telemetry/config`의 `telemetryConfig`로 검증한다. 값이 틀리면 텔레메트리 없이 넘어가고 오류는 CLI의 전체 설정 검증이 보고한다. ESM 훅은 프로세스마다 한 번만 등록한다.
- `@opentelemetry/*` 의존성은 `^`가 아니라 `~` 범위를 쓴다(예외). `sdk-node`가 하위 패키지를 정확한 판으로 고정하므로 `^`는 같은 패키지의 사본이 둘 생기게 한다(api `~1.10.0`, 안정 패키지 `~3.1.2`, 실험 패키지 `~0.302.0`). `auto-instrumentations-node`(`~0.84.1`)와 `semantic-conventions`(`~1.45.0`)는 `sdk-node`와 판 계열이 따로라 각자 자기 계열의 `~`를 쓴다.

## 3. 근거

- 레지스트리 방식은 스키마 한 곳에서 문서·예시·공개 설정을 모두 만들어 어긋남을 없앤다.
- 암호문에 형식 버전과 `keyId`를 넣어 두면 알고리즘과 키를 나중에 바꿔도 기존 값을 읽을 수 있다.
- 체크섬과 어드바이저리 잠금은 "적용된 파일이 조용히 바뀜"과 "동시 시작 경쟁"이라는 가장 흔한 두 사고를 막는다.
- 모드를 한 번 정하고 고정하면 같은 DB가 다른 정책 모양으로 바뀌는 일이 없다.

## 4. 영향

- 암호문 형식과 `core.schema_migrations` 열, 어드바이저리 잠금 상수는 공개 계약이다. 바꾸려면 새 ADR이나 이 ADR의 개정이 필요하다.
- 재암호화 명령이 없으므로 0단계에서는 키를 교체해도 기존 값은 복호화만 되고 다시 쓰이지 않는다. 1단계에서 명령을 추가한다.
- 린트로 `app.system` 직접 설정을 막는 규칙은 1단계에서 추가한다.

## 5. 결정 기록

| # | 항목 | 결정 |
|---|---|---|
| 1 | 패키지 | `config`, `db`, `http`(`/fastify`·`/hono` 서브패스), `telemetry`, `testing` |
| 2 | 설정 메타데이터 | Zod 4 레지스트리, `env()`를 마지막에 감싼다 |
| 3 | 암호문 | `sb1:<keyId>:<base64url(iv‖ct‖tag)>`, AES-256-GCM, `aad` 사용. 재암호화 명령은 1단계 이후 |
| 4 | 마이그레이션 파일 | `NNNN_<설명>.sql`, `-- sillplate:no-transaction`, sha256 체크섬, 기록 테이블 열 고정 |
| 5 | 메이저 규칙 | M → M+1은 `requires`·`baseline`으로만, 건너뛰기 금지 |
| 6 | 동시 실행 | 어드바이저리 잠금 `7020251208` |
| 7 | DB 모드 | `roles` / `single`, 마이그레이션 전 판정 후 고정, `app.system` 우회는 `single`에서만, 마이그레이션은 `SET ROLE app_owner`. 역할 만들기는 `pg_authid` 잠금으로 차례로(2026-12-25 추가) |
| 8 | 요청 ID | 패턴 통과 시 그대로, 아니면 새 UUIDv7 |
| 9 | DCO | DCO GitHub App이 외부 기여자 커밋을 검사. 2026-12-11 개정: 저장소 멤버 커밋까지 검사하던 것에서 멤버를 면제하는 것으로 바꿨다 |
| 10 | DB 연결 끊김 오류 | `createDb()`가 쉬는 연결(풀 `'error'`)과 빌려 간 연결(클라이언트 `'error'`)의 끊김 오류를 연결마다 많아야 한 번 `onError`(기본 `console.error`)로 넘긴다. 프로세스를 죽이지 않는다(2026-12-11 추가) |
| 11 | DB 풀의 시간 제한 | `createDb()`의 `connectionTimeoutMs`·`queryTimeoutMs`. 기본은 제한 없음, 마이그레이션 풀에는 금지(2026-12-25 추가). `/ready`는 전용 풀 `createProbeDb()`(2026-12-26 추가) |
| 12 | 모르는 마이그레이션 | 2026-12-25 개정: 상태 확인·앱 시작까지 모두 `MigrationError`로 멈추던 것에서 실행기만 멈추는 것으로 바꿨다 |
