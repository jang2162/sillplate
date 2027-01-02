# @sillplate/db

## 0.3.0

### Minor Changes

- 4be05aa: Add `before` to `withTenant` and `withTenantClient`. It runs in the same transaction before the role and the organization are set, so it can lock a row that the organization role cannot read.

### Patch Changes

- Updated dependencies [4be05aa]
  - @sillplate/config@0.3.3

## 0.2.3

### Patch Changes

- 92f048a: `enterTenantClient(client, orgId, mode)`: 이미 열린 트랜잭션을 조직 하나로 좁힙니다. `@sillplate/auth`가 첫 설정의 트랜잭션에서 서비스의 함수를 부를 때 씁니다. 서비스는 그대로 `withTenant`, `withTenantClient`를 쓰면 됩니다.
- Updated dependencies [92f048a]
  - @sillplate/config@0.3.2

## 0.2.2

### Patch Changes

- fc67df4: - `acquireServerLock`에 `onWaiting`을 더했습니다. 앞 서버를 기다리기 시작할 때 한 번 부릅니다.
  - `createDb<Tables>`, `createProbeDb<Tables>`, `DbHandle<Tables>`로 서비스의 테이블 타입을 받습니다. 주지 않으면 지금처럼 `Kysely<unknown>`입니다.
- a5a4aad: 설치한 패키지에 `CHANGELOG.md`가 들어 있습니다.
- Updated dependencies [a5a4aad]
  - @sillplate/config@0.3.1

## 0.2.1

### Patch Changes

- 147d46d: **`@sillplate/config` 0.3.0이 필요합니다. `@sillplate/*` 다섯 패키지를 한 번에 올리세요.** 이 패키지만 올리면 `@sillplate/config`가 두 벌 설치되어 시크릿 가림이 조용히 빠질 수 있습니다.
  
  새 core 마이그레이션은 없습니다. 올리거나 되돌릴 때 DB를 건드리지 않습니다.
  
  - `databaseFailure(err)`: DB에 닿지 못한 오류를 가릅니다. `unavailable`은 아무것도 보내지 않은 것, `interrupted`는 반영됐는지 모르는 것입니다. `registerCore`의 `mapError`에서 503으로 옮기는 데 씁니다.
  - `createProbeDb(config)`: `/ready`만 쓰는 작은 풀입니다. `dbReadiness(pool, sources, { service })`는 서비스의 남은 마이그레이션까지 봅니다.
  - `withTenantClient`, `withSystemClient`: Kysely가 아닌 도구(Drizzle, `pg`)로 쓰는 `withTenant`, `withSystem`입니다.
  - `withTenant`, `withSystem`에 선택 인자 `{ isolationLevel }`을 더했습니다.
  - `withAllOrgs(db, work)`: RLS를 켠 뒤의 마이그레이션에서 모든 조직의 행을 고칩니다. 감싸지 않으면 `single` 모드에서 오류 없이 0행을 고칩니다.
  - `grantAppLogin({ pool, login, password, grants })`: 앱 전용 DB 로그인을 만들고 권한을 줍니다. `org_id`가 있는 테이블은 `beforeOrg: true`를 적지 않으면 거절합니다.
  - `dbConfig`에 값의 타입이 살아 있고 `DbValues`를 내보냅니다.
- 762e9f3: 새 서브패스 `@sillplate/db/lock`을 더했습니다.
  
  - `lockDirectory(dir, { waitMs, file })`: 폴더 하나를 한 프로세스만 쓰게 합니다. 프로세스가 죽으면 풀립니다. 이미 잠금을 쓰던 앱은 쓰던 파일 이름을 `file`로 주세요.
  - `acquireServerLock(pool, { key, waitMs, onLost, onRegained, onTaken })`: DB 하나에 서버를 하나만 돌게 합니다. 연결이 끊기면 다시 잡습니다. 이미 advisory lock을 쓰던 앱은 쓰던 값을 `key`로 주면 옛 버전과 서로를 알아봅니다.
- Updated dependencies [68bda9a]
  - @sillplate/config@0.3.0

## 0.2.0

### Minor Changes

- 4f8b16f: 이미 데이터가 있는 서비스가 core를 들일 때 쓰는 권한 도우미를 더하고, 앞 버전의 앱이 새 스키마에서 계속 뜨게 합니다.
  
  **깨지는 변경**
  
  - 새 마이그레이션 `0002_service_adoption.sql`이 있습니다. 적용한 DB에서는 **0.1.x로 만든 앱이 뜨지 않고, 떠 있던 앱의 `/ready`도 503이 됩니다.** 0.1.x는 모르는 마이그레이션을 거부하기 때문입니다. 0.2.0부터는 이 문제가 없습니다.
  - `ServiceMigrator`의 `pending`이 필수입니다. 전에는 빼면 남은 것을 0건으로 세어, 서비스 마이그레이션을 적용하지 않은 채 앱이 떴습니다.
  - `MigrationStatus`에 `ahead`가 생겼습니다. 이 타입의 값을 직접 만드는 코드(시험의 가짜 객체 등)만 고치면 됩니다.
  
  **더한 것**
  
  - 앱 시작(`assertMigrationsApplied`)과 `/ready`(`dbReadiness`)가 더 새로운 버전이 적용한 core 마이그레이션을 받아들입니다. `getMigrationStatus().ahead`에 그 목록이 있습니다. `runMigrations`는 전처럼 거부합니다. 메이저는 바로 다음 것까지만 받아들입니다.
  - `core.grant_tenant_access(regclass)`: RLS를 켜기 전에 `app_user`·`app_system`에 테이블 권한만 줍니다. 격리하지는 않습니다.
  - `core.grant_app_login(regrole)`: 슈퍼유저가 아닌 로그인으로 앱을 띄울 때 필요한 권한을 줍니다.
  - `createDb(cfg, { connectionTimeoutMs, queryTimeoutMs })`: 연결과 질의의 시간 제한입니다. 기본은 전처럼 제한이 없습니다. `queryTimeoutMs`를 준 풀은 `runMigrations`에 쓸 수 없습니다.
  - 한 서버의 여러 DB가 동시에 처음 `migrate`를 실행해도 역할 만들기가 부딪치지 않습니다.
  
  **0.1.x에서 올리기**
  
  1. `pnpm up --latest "@sillplate/*"`로 모든 패키지를 함께 올리고, `ServiceMigrator`에 `pending`이 없으면 더하세요.
  2. 이번 한 번은 롤링 배포를 하지 말고 앱을 멈춘 뒤 `<서비스> migrate`를 실행하고 새 버전을 띄우세요.
  3. 0.1.x로 되돌리려면 적용 전의 백업을 복원해야 합니다. 배포 전에 백업하세요.

### Patch Changes

- Updated dependencies [0deef32]
  - @sillplate/config@0.2.0

## 0.1.2

### Patch Changes

- 12dca53: README의 `createDb` 연결 끊김 설명에서 긴 문장을 나눴습니다. 동작은 그대로입니다.

## 0.1.1

### Patch Changes

- 79ed134: `createDb()`가 DB 연결이 서버 쪽에서 끊긴 오류를 받아 처리합니다. 전에는 쉬고 있던 연결이나 트랜잭션·`pool.connect()`로 빌려 간 연결이 끊기면(DB 재시작, `pg_terminate_backend`, 네트워크 끊김) 처리되지 않은 오류로 프로세스가 죽었습니다. 이제 실행 중이던 쿼리만 실패하고, 끊긴 연결은 버린 뒤 다음 쿼리에서 새로 연결합니다. 오류는 새 옵션 `createDb(cfg, { onError })`로 연결마다 많아야 한 번 넘기며(`pool.query()` 실행 중에 끊기면 오류가 호출자에게만 갑니다. pg-pool이 붙이는 `client` 속성은 뗍니다), 없으면 `console.error`에 오류 코드와 메시지를 씁니다.

## 0.1.0

### Minor Changes

- dc953b4: 첫 릴리스. `core` 스키마 마이그레이션 실행기(잠금·체크섬·서비스 훅), DB 모드, `withTenant`/`withSystem`, `core.enable_tenant_rls()`, 준비 상태(`dbReadiness`)를 제공합니다.

### Patch Changes

- ca0b297: `createDb().close()`가 모든 DB 연결의 소켓이 닫힌 뒤에 끝납니다. 전에는 `pg` 풀의 `end()`처럼 소켓이 열린 채 끝나서, 닫은 직후 서버가 내려가면 연결이 서버의 종료 오류(`57P01`)를 받아 처리되지 않은 오류가 될 수 있었습니다. 서버가 응답하지 않아 소켓이 닫히지 않으면 2초 뒤 남은 소켓을 끊고 끝나므로, 종료가 멈추지 않습니다.
  
  `@sillplate/testing`에 같은 보장을 하는 `createTestPool`(콜백 형태 `end(cb)` 포함)과, 서버가 응답하지 않는 상황을 흉내 내는 TCP 프록시 `startStallingProxy`를 추가했습니다.
- Updated dependencies [dc953b4]
  - @sillplate/config@0.1.0
