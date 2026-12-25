# ADR-0005 DB 마이그레이션

- 상태: **결정됨** (2026-12-07, 「결정 기록」의 항목 모두 제안대로 확정; 개정 2026-12-08, 0단계 검증 결과; 개정 2026-12-25, 「앞 버전의 앱과 새 스키마」 추가; 개정 2026-12-26, 「RLS를 켠 뒤의 데이터 마이그레이션」 추가)
- 날짜: 2026-12-07 (개정 2026-12-08, 2026-12-25, 2026-12-26)
- 관련: saas-guidelines 「셀프호스트 배포·릴리스 정책」, 「공통 기능 배치」의 「공개」(`db`), ADR-0001(PostgreSQL, pg-boss), ADR-0002(「행 수준 보안(RLS)」, 「core 패키지의 DB 요구 사항」), ADR-0003(감사 로그 파티션), ADR-0004(설정)

## 1. 맥락

- core 패키지(인증·조직, 감사 로그, 아웃박스, 웹훅, API 토큰 등)가 자기 테이블을 갖고, 서비스는 그 위에 자기 테이블을 만든다.
- 서비스마다 DB 도구가 다르다: ERDD·dodok.chat은 Drizzle, wirebound는 Kysely. 이 선택은 서비스에 맡긴다(ADR-0001 「서비스가 고르는 것」).
- 셀프호스트 사용자는 버전을 건너뛰어 업그레이드하기도 한다.
- 클라우드는 무중단 배포(롤링)를 한다. 잠깐 동안 이전 버전과 새 버전 코드가 같은 DB를 쓴다.

## 2. core와 서비스의 마이그레이션 분리

| | core | 서비스 |
|---|---|---|
| 형식 | **ORM과 무관한 SQL 파일** | 서비스가 쓰는 도구 그대로(drizzle-kit, Kysely migrator 등) |
| 위치 | core 각 패키지의 `migrations/` (npm 패키지에 포함) | 서비스 저장소 |
| 실행기 | core `db` 패키지의 자체 실행기 | 서비스 도구 |
| 기록 테이블 | `core.schema_migrations` (패키지별 구분) | 서비스 도구의 기록 테이블 |
| 실행 순서 | **먼저** | core 다음 |

- 서비스 테이블은 core 테이블을 외래 키로 참조할 수 있다(예: `REFERENCES core.organization(id)`). 반대 방향은 없다.
- 서비스 마이그레이션은 core 스키마를 **절대 수정하지 않는다.**

### 2.1 core 실행기

- 파일 이름: `NNNN_설명.sql` (패키지 안에서 번호순).
- 패키지 간 순서: core 패키지 의존 관계 순서(예: `auth` → `org` → `audit-log` → `webhooks`).
- 파일마다 체크섬을 기록한다. 이미 적용된 파일이 바뀌면 실행을 거부한다.
- 파일 하나를 트랜잭션 하나로 실행한다(`CREATE INDEX CONCURRENTLY`처럼 트랜잭션 밖에서만 되는 문장은 파일 머리에 표시하고 따로 실행).
- Postgres advisory lock으로 동시에 두 실행기가 돌지 않게 한다(여러 컨테이너가 동시에 시작하는 경우).

## 3. core 내부의 DB 접근

- core 패키지 내부 코드는 **`pg` 드라이버 + Kysely(쿼리 빌더)** 를 쓴다. 서비스의 ORM 선택과 무관하다.
- Better Auth는 **내장 Kysely 어댑터**로 연결한다. 별도 ORM 어댑터가 필요 없다.
- Better Auth와 플러그인이 쓰는 테이블 정의는 core가 **SQL 마이그레이션으로 고정**해서 배포한다. Better Auth 버전을 올릴 때 스키마 변경이 있으면 core가 새 마이그레이션 파일을 낸다(Better Auth의 자동 마이그레이션은 쓰지 않는다).
- 서비스는 core 테이블을 직접 쿼리하지 않고 core 패키지의 함수를 쓴다. 조인이 필요하면 core가 제공하는 **읽기 전용 뷰**를 쓴다.

## 4. Postgres 스키마 분리

```
Postgres DB (서비스 하나)
├── core     schema  ← core 패키지 테이블 (organization, member, audit_event, outbox_event, …)
├── pgboss   schema  ← 작업 큐 (pg-boss 기본)
└── public   schema  ← 서비스 테이블
```

- 이름 충돌을 막는다. 예: ERDD는 지금 자체 `org` 관련 테이블이 있다.
- 서비스 ORM 도구가 core 테이블을 "모르는 테이블"로 보고 지우려 하는 사고를 막는다. **서비스 도구는 `public` 스키마만 관리하도록 설정한다**(예: drizzle-kit의 스키마 필터. Drizzle 1.0부터 기본값이 "모든 스키마"이므로 반드시 지정).
- Better Auth 테이블을 `core` 스키마에서 쓰는 구성은 saas-guidelines 「구현 로드맵」의 0단계에서 실제로 검증한다. 문제가 있으면 `public` 스키마 + `core_` 테이블 접두어로 대신한다.
- 0단계 검증(2026-12-08): Better Auth(1.7.30) Kysely 어댑터가 `database: { dialect, type: 'postgres', schemaName: 'core' }` 설정으로 core 스키마에서 동작함(`kysely.withSchema()`를 직접 넘기지 않고 `schemaName` 옵션 사용, `public`에는 Better Auth 테이블이 생기지 않음). drizzle-kit(1.0.0-rc.6)은 `schemaFilter: ['public']`로 core가 보존되고, 필터를 빼면 `core` 스키마와 `core.schema_migrations`·`core.db_mode` 삭제를 시도함 — tests/compat
- Kysely `Migrator`는 스키마를 비교하지 않고 서비스가 작성한 마이그레이션 파일의 `up(db)`만 실행하므로 core 스키마를 지우지 않는다. 기록 테이블의 스키마는 `migrationTableSchema`로 정하고, 한 번 정한 값은 바꾸지 않는다(kysely 0.29.9 `dist/migration/migrator.js`의 `getMigrations`와 `up(db)` 호출, `migrator.d.ts`의 `migrationTableSchema` 주석에서 확인).

## 5. 실행 방식

| 방식 | 사용처 | 동작 |
|---|---|---|
| **별도 마이그레이션 단계 (기본)** | 클라우드, Helm, Compose | `<서비스> migrate` 명령을 앱보다 먼저 실행. Compose는 `migrate` 서비스(wirebound·ERDD가 이미 쓰는 방식), ECS는 배포 전 일회성 태스크, Helm은 업그레이드 전 Job |
| 시작 시 자동 실행 | 컨테이너 하나로 띄우는 단순 셀프호스트 | `MIGRATE_ON_START=true`. advisory lock으로 동시 실행 방지 |

- `<서비스> migrate`는 core 마이그레이션 → 서비스 마이그레이션 순서로 한 번에 실행한다. 서비스가 자기 도구를 연결하는 지점(훅)을 core `db` 패키지가 제공한다.
- **앱은 시작할 때 미적용 마이그레이션이 있으면 시작을 거부**하고, 실행할 명령을 알려 준다(ADR-0004 「검증」과 같은 방식의 오류 메시지).
- `<서비스> migrate status`로 적용된 것과 남은 것을 보여 준다.

## 6. 변경 규칙

### 6.1 앞으로만 진행

- 되돌리는(down) 마이그레이션은 만들지 않는다.
- 문제가 생기면 **고치는 마이그레이션을 새로 낸다.** 데이터 손상은 백업·시점 복구로 대응한다(saas-guidelines 「백업 위치」).

### 6.2 무중단을 위한 두 단계 변경

롤링 배포 중에는 이전 버전 코드(N-1)와 새 버전 코드(N)가 같은 스키마를 쓴다. 그래서 **릴리스 N의 스키마는 N-1 코드와도 호환되어야 한다.**

| 변경 | 방법 |
|---|---|
| 컬럼·테이블 추가 | 한 번에 가능 (새 컬럼은 NULL 허용 또는 기본값) |
| 컬럼 이름 변경 | ① 새 컬럼 추가 + 양쪽에 쓰기 → ② 다음 릴리스에서 읽기 전환 → ③ 그다음 릴리스에서 옛 컬럼 삭제 |
| 컬럼·테이블 삭제 | 코드가 더 이상 쓰지 않는 릴리스가 나간 **다음 릴리스**에서 삭제 |
| NOT NULL 추가 | 데이터 채우기 → 다음 릴리스에서 제약 추가 (`NOT VALID` 후 `VALIDATE`) |
| 큰 인덱스 | `CREATE INDEX CONCURRENTLY` |
| 대량 데이터 변환 | 마이그레이션에서 하지 않고 백그라운드 작업(pg-boss)으로 나눠 처리 |

#### 6.2.1 앞 버전의 앱과 새 스키마

앞 버전의 앱은 자기가 모르는 core 마이그레이션이 적용된 DB를 만난다. 롤링 배포 중이거나 앱만 앞 버전으로 되돌린 경우다.

| 동작 | 모르는 마이그레이션을 만나면 |
|---|---|
| 앱 시작(`assertMigrationsApplied`), `/ready`(`dbReadiness`) | 받아들인다. 위 규칙이 새 스키마와 앞 버전 코드의 호환을 보장한다 |
| `migrate status` | 받아들이고 모르는 것을 `ahead`로 따로 보여 준다 |
| `migrate`(`MIGRATE_ON_START` 포함) | **거부한다.** 앞 버전의 실행기가 새 스키마를 고치지 못하게 한다 |

- 메이저는 바로 다음 것까지만 받아들인다. 더 앞선 DB는 N-1이 아니므로 앱도 시작하지 않는다.
- 이미 적용된 파일의 내용이 다르면(체크섬) 앱도 시작하지 않는다. 앞선 것이 아니라 갈라진 것이다.
- 코드는 DB가 몇 릴리스 앞섰는지 모른다. 두 릴리스 이상 되돌려도 앱은 뜨지만 호환을 보장하지 않는다. 되돌리는 것은 바로 앞 릴리스까지다.
- `migrate`를 앱보다 먼저 실행하는 배포(Compose, Helm)를 되돌릴 때는 `migrate` 단계를 건너뛴다.

### 6.3 버전 건너뛰기와 메이저 버전

- 같은 메이저 안에서는 **어느 버전에서든 최신으로 바로 올라갈 수 있다.** 모든 마이그레이션을 유지하기 때문이다.
- 메이저 버전을 올릴 때 이전 마이그레이션을 **기준 스키마 하나로 합친다**(squash).
- 그래서 메이저를 건너뛸 수는 없다. 예: 1.x → 3.x로 가려면 1.x 마지막 → 2.x 마지막 → 3.x 순서로 올린다. 실행기가 이를 검사해서 안내한다.
- 이 규칙을 saas-guidelines 「셀프호스트 배포·릴리스 정책」에 반영했다.

## 7. RLS와 DB 역할

### 7.1 RLS 적용 도우미

core가 SQL 함수를 제공하고, 서비스 마이그레이션은 테넌트 테이블마다 이 함수를 호출한다.

```sql
-- 서비스 마이그레이션 안에서
CREATE TABLE document ( id uuid PRIMARY KEY, org_id uuid NOT NULL REFERENCES core.organization(id), ... );
SELECT core.enable_tenant_rls('public.document');   -- RLS 켜기 + FORCE + tenant_isolation 정책 + app_user 권한
```

- ADR-0002 「테스트」의 "RLS 미적용 테이블 탐지 테스트"가 `org_id` 컬럼이 있는데 정책이 없는 테이블을 찾아낸다.

### 7.2 DB 역할

| 모드 | 역할 | 사용처 |
|---|---|---|
| **역할 분리 (기본)** | `app_owner`(마이그레이션), `app_user`(앱), `app_system`(조직을 가로지르는 작업) — ADR-0002 「행 수준 보안(RLS)」 | 클라우드, 역할을 만들 수 있는 셀프호스트 |
| 단일 계정 | DB 계정 하나. 테이블에 `FORCE ROW LEVEL SECURITY`를 걸어 소유자도 RLS를 따르게 하고, 시스템 작업은 트랜잭션 변수(`app.system = on`)로만 우회 | 역할을 만들 수 없는 관리형 DB를 쓰는 셀프호스트 |

- `<서비스> migrate`는 역할 생성 권한이 있으면 역할을 만들고, 없으면 단일 계정 모드로 동작한다. 어느 모드인지 시작 로그와 `config check`에 표시한다.
- 앱(`serve`)은 마이그레이션과 다른, 슈퍼유저가 아닌 로그인으로 띄운다. 만드는 법과 권한은 ADR-0010 「앱 전용 DB 로그인」.
- 단일 계정 모드의 시스템 우회는 core 내부 함수에서만 설정한다(서비스 코드에서 직접 설정하지 못하게 린트로 막음). 역할 분리보다 약하다는 점을 셀프호스트 문서에 적는다.

### 7.3 RLS를 켠 뒤의 데이터 마이그레이션

`core.enable_tenant_rls`를 부른 테이블의 행은 테이블의 주인도 정책을 따라서만 본다(`FORCE`). 그래서 그 뒤의 마이그레이션에서 `UPDATE`를 그냥 쓰면 `single` 모드에서는 **오류 없이 0행을 고치고 성공으로 끝난다.** 슈퍼유저로 실행하는 `roles` 모드에서는 모두 고쳐져 시험에서 드러나지 않는다.

- 데이터를 고치는 일은 되도록 `core.enable_tenant_rls`보다 앞에 둔다.
- 뒤에 두어야 하면 `withAllOrgs(db, work)`로 감싼다. 열린 마이그레이션 트랜잭션 안에서 모든 조직의 행을 보게 하고, 끝나면 역할과 설정을 앞의 값으로 되돌린다.
- 스키마를 바꾸는 문장은 밖에서 한다. `roles` 모드의 안쪽 역할 `app_system`은 테이블의 주인이 아니다.
- 요청을 처리하는 코드에서는 쓰지 않는다. 그 자리는 `withTenant`와 `withSystem`이다.
- SQL 파일로 마이그레이션하는 도구(Drizzle)는 같은 일을 문장으로 적는다. 파일 하나가 트랜잭션 하나여야 한다.

```sql
DO $$
BEGIN
  IF (SELECT mode FROM core.db_mode) = 'roles' THEN PERFORM set_config('role', 'app_system', true);
  ELSE PERFORM set_config('app.system', 'on', true); END IF;
END
$$;
UPDATE public.note SET body = trim(body);
DO $$
BEGIN
  PERFORM set_config('role', 'none', true), set_config('app.system', '', true);
END
$$;
```

## 8. 테스트 (CI)

- **빈 DB에서 전체 적용:** core + 서비스 마이그레이션을 처음부터 실행.
- **업그레이드 테스트:** 직전 릴리스의 스키마와 데이터 샘플을 복원한 뒤 새 마이그레이션 적용.
- **N-1 호환 테스트:** 새 스키마에 직전 릴리스 코드의 주요 테스트를 실행(「무중단을 위한 두 단계 변경」의 규칙 확인).
- **스키마 비교:** 적용 결과를 덤프해서 저장소의 기대 스키마와 비교.
- **RLS 탐지 테스트:** 「RLS 적용 도우미」. `@sillplate/testing`의 `findUnprotectedTables`를 쓴다.
- 체크섬 변경 검사: 이미 릴리스된 마이그레이션 파일이 수정되면 실패.

## 9. 영향

- core `db` 패키지: 실행기, 체크섬, advisory lock, `migrate`·`migrate status` 명령, 서비스 도구 연결 훅, 메이저 건너뛰기 검사, `enable_tenant_rls`, 역할 생성·단일 계정 모드.
- 각 서비스: 마이그레이션 도구를 `public` 스키마로 제한, `<서비스> migrate` 명령에 연결, 기존 자체 인증·조직 테이블을 core 테이블로 옮기는 마이그레이션(서비스 준비 시).
- saas-guidelines 「셀프호스트 배포·릴리스 정책」, 「공통 기능 배치」의 「공개」, 「공통 설계 기준」을 이 문서에 맞게 고쳤다.

## 10. 결정 기록

| # | 항목 | 결정 |
|---|---|---|
| 1 | core·서비스 마이그레이션 분리 | core는 ORM과 무관한 SQL 파일 + 자체 실행기, 서비스는 기존 도구 유지. core 먼저 실행 |
| 2 | core 내부 DB 접근 | `pg` + Kysely, Better Auth는 내장 Kysely 어댑터. Better Auth 스키마는 core SQL 마이그레이션으로 고정 |
| 3 | 스키마 분리 | core 테이블은 `core` 스키마, 서비스는 `public`. 서비스 도구는 `public`만 관리 (검증 실패 시 `core_` 접두어) |
| 4 | 실행 방식 | 별도 `migrate` 단계 기본, 단순 셀프호스트는 `MIGRATE_ON_START`. 미적용이 있으면 앱 시작 거부. 2026-12-25 개정: 앱이 모르는 마이그레이션이 적용된 DB에서도 시작을 거부하던 것에서 시작하는 것으로 바꿨다(거부는 `migrate`만) |
| 5 | 변경 규칙 | 앞으로만, N-1 호환(두 단계 변경), 메이저마다 합치기, 메이저 건너뛰기 불가 |
| 6 | DB 역할 | 3역할 분리 기본, 역할을 못 만드는 환경은 단일 계정 모드 허용. 2026-12-26 추가: RLS를 켠 뒤의 데이터 마이그레이션은 `withAllOrgs` 안에서 |
