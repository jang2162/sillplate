# ADR-0002 테넌트 모델과 권한 모델

- 상태: **결정됨** (2026-12-03, 「결정 기록」의 항목 모두 확정. 그중 core의 DB 요구 사항은 「DB 밖의 데이터와 core 공통 요구 사항」으로 보완. 2026-12-08 「행 수준 보안(RLS)」의 정책 식 개정. 2026-12-25 「식별자」에 기본 조직 예약 추가. 2027-01-01 「조직 밖의 권한」의 인스턴스 관리자 역할 개정)
- 날짜: 2026-12-03 (개정 2026-12-08, 2026-12-25, 2027-01-01)
- 관련: saas-guidelines 「seat 정의」, 「조직에서 쓰는 경우와 데이터 소유권」, 「계정 구조: "모든 사용자는 개인 조직을 가진다"」, 「테넌트 격리」, 「Entitlements」, 「인증·조직 관리 기본 기능」, 「인증 배포 구조」, ADR-0001

## 1. 맥락

- 인증·조직은 Better Auth organization 플러그인으로 구현한다(ADR-0001).
- 서비스는 독립 브랜드이며 **서비스마다 DB가 따로**다(saas-guidelines 「핵심 원칙」의 "서비스마다 독립 브랜드", 「인증 배포 구조」).
- 개인·조직 라이선스 구분이 없다. 개인 조직 또는 초대받은 조직에서 서비스를 쓴다(saas-guidelines 「조직에서 쓰는 경우와 데이터 소유권」).
- 데이터 소유권은 데이터가 있는 조직의 소유자에게 있다(saas-guidelines 「조직에서 쓰는 경우와 데이터 소유권」).
- 셀프호스트와 클라우드가 같은 코드로 동작해야 한다.

## 2. 테넌트 모델

### 2.1 테넌트 = 조직

- 테넌트는 Better Auth의 `organization` 레코드 하나다.
- 서비스 DB가 서비스마다 분리되므로, **앱 DB 안에서는 `org_id`만으로 테넌트를 식별**한다.
- `platform`에서는 `(service_id, org_id)` 쌍으로 식별한다(saas-guidelines 「인증 배포 구조」).

### 2.2 조직 종류

`organization`에 추가 필드 `kind`를 둔다.

| kind | 설명 | 규칙 |
|---|---|---|
| `personal` | 개인 조직 | seat 1 고정, 초대 불가, 단독 삭제 불가(계정 삭제 시 함께 삭제) |
| `team` | 일반 조직 | 초대·역할·조직 정책 사용 |

생성 시점은 서비스 설정 `personalOrg`로 정한다.

| 설정 | 동작 | 사용처 |
|---|---|---|
| `auto` | 가입 직후 개인 조직을 자동 생성(Better Auth `user.create.after` 훅)하고 활성 조직으로 지정 | 개인 모델 서비스 (saas-guidelines 「계정 구조: "모든 사용자는 개인 조직을 가진다"」) |
| `none` | 개인 조직을 만들지 않음. 온보딩에서 첫 `team` 조직을 만들고 그 시점에 체험 시작 | 팀 모델 서비스 (saas-guidelines 「무료·체험」) |

셀프호스트 단일 사용자 모드(saas-guidelines 「셀프호스트 (개인 모델 서비스)」)는 `auto`와 같고, 조직 UI를 숨긴다.

### 2.3 식별자

- 모든 기본 키는 **UUIDv7**(시간순 정렬)이고, 앱에서 생성한다. Better Auth의 ID 생성 설정도 같은 함수로 맞춘다.
- 외부에 보이는 조직 식별자는 `slug`, 내부 참조는 UUID다.
- slug `default`와 UUID `00000000-0000-7000-8000-000000000001`은 기본 조직의 것으로 예약한다(ADR-0010 「기본 조직」).

### 2.4 테넌트 데이터 테이블 규칙

- 테넌트 소유 테이블은 모두 `org_id uuid NOT NULL`을 가진다.
- 인덱스와 고유 제약은 `org_id`로 시작한다. 예: `UNIQUE (org_id, slug)`.
- 조직 삭제 시 `ON DELETE CASCADE`에 기대지 않는다. 삭제 작업(「라이프사이클」)이 테이블 순서대로 지운다.

### 2.5 행 수준 보안(RLS)

**DB 역할**

| 역할 | 용도 | RLS |
|---|---|---|
| `app_owner` | 마이그레이션, 테이블 소유자 | 해당 없음 |
| `app_user` | 앱 요청 처리 | **적용** (BYPASSRLS 없음) |
| `app_system` | 조직을 가로지르는 시스템 작업(삭제 작업, 집계, 백오피스) | BYPASSRLS. 사용 위치를 코드에서 제한하고 사용 시 감사 로그 |

**정책**

```sql
ALTER TABLE <tenant_table> ENABLE ROW LEVEL SECURITY;
ALTER TABLE <tenant_table> FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON <tenant_table>
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);
```

- `NULLIF`: 트랜잭션 범위로 설정한 값은 트랜잭션이 끝나면 빈 문자열로 남아, 그대로 `::uuid`로 바꾸면 같은 연결의 다음 트랜잭션에서 오류가 난다(2026-12-08 개정, ADR-0008 「DB 모드」).

- 요청마다 트랜잭션 시작 시 `SELECT set_config('app.org_id', $1, true)`로 설정한다(트랜잭션 범위). 트랜잭션 단위 커넥션 풀러와도 호환된다.
- 설정이 없으면 아무 행도 보이지 않는다(fail closed).
- **인증 테이블은 RLS 대상에서 제외한다**(`user`, `session`, `account`, `verification`, `organization`, `member`, `invitation` 등). 한 사용자가 여러 조직에 속하므로 조직 단위로 나눌 수 없다. 이 테이블은 `auth`·`org` 패키지만 접근한다.

### 2.6 요청 컨텍스트

```
요청
 → 1. 인증: 세션 쿠키 또는 API 토큰 확인
 → 2. 조직 결정
        웹 UI: URL 경로의 조직 slug  (/{orgSlug}/...)
        API 토큰: 토큰에 묶인 조직
        session.activeOrganizationId: 첫 화면 이동용 기본값으로만 사용
 → 3. 멤버십 확인: 해당 조직의 활성 멤버인가, 역할은 무엇인가
 → 4. 테넌트 컨텍스트 저장 (AsyncLocalStorage: userId, orgId, role, 권한 집합)
 → 5. DB 작업은 withTenant(orgId, tx => ...) 로만 수행 (set_config 포함)
```

- 조직을 URL 경로에 두어 링크 공유, 여러 탭에서 다른 조직 사용, 북마크가 자연스럽게 동작하게 한다.

### 2.7 소유자

- **조직마다 소유자는 정확히 1명**.
  - Better Auth는 마지막 소유자 제거를 막는다. 여기에 두 번째 소유자 지정을 막는 훅을 추가한다.
- 소유자 = 데이터 소유자(saas-guidelines 「조직에서 쓰는 경우와 데이터 소유권」) = 기본 결제 담당자.
- **소유권 이전:** 소유자가 다른 멤버를 지정하고 재인증(2FA 포함)한다. 이전 후 기존 소유자는 관리자가 된다. 감사 로그 기록, 양쪽에 이메일 통지.

### 2.8 라이프사이클

| 대상 | 규칙 |
|---|---|
| 조직 삭제 | 소유자만, 재인증 필요. 즉시 소프트 삭제(`deleted_at`) → 30일 뒤 삭제 작업이 영구 삭제. 30일 안에는 복구 가능. 클라우드에서는 구독 해지와 연동 |
| 계정 삭제 | 다른 멤버가 있는 `team` 조직의 소유자이면 먼저 소유권을 이전해야 한다. 개인 조직은 함께 삭제 |
| 결제 실패·체험 종료 | saas-guidelines 「결제 실패 라이프사이클」의 일정. 이 문서와 무관하게 entitlements가 처리 |

### 2.9 seat 집계와 platform 연동

`member`에 추가 필드를 둔다.

| 필드 | 용도 |
|---|---|
| `kind` (`human` \| `service`) | 서비스 계정은 seat에서 제외(saas-guidelines 「seat 정의」) |
| `last_active_at` | fair billing의 비활성 판단(saas-guidelines 「seat 정의」, 기준 일수 `[미정]`) |
| `deactivated_at` | SCIM 비활성화 시 설정. seat 제외, 로그인 차단 |

`platform`으로 보내는 이벤트(아웃박스 테이블 + pg-boss로 전달, 셀프호스트에서는 전송하지 않음):

- `org.created`, `org.deleted`, `org.restored`
- `member.added`, `member.removed`, `member.role_changed`, `member.deactivated`, `member.reactivated`
- `member.activity_rollup` (하루 단위 활성 멤버 집계)

### 2.10 DB 밖의 데이터와 core 공통 요구 사항 (보완, 2026-12-03)

서비스마다 저장 방식이 다르다(Postgres, SQLite, Git 파일, 오브젝트 스토리지, 실시간 채널). 각 서비스의 데이터 구조와 이전 방법은 **서비스를 준비하면서 정한다.** 여기서는 core 패키지가 의존하는 공통 규칙만 정한다.

#### 2.10.1 core 패키지의 DB 요구 사항 — **PostgreSQL 필수**

- core의 인증·조직(Better Auth 테이블), 감사 로그(파티션), 아웃박스·작업 큐(pg-boss), API 토큰, 웹훅은 **PostgreSQL을 전제**로 한다.
- 이유: pg-boss와 RLS, 테이블 파티션이 Postgres 전용이고, 두 DB를 함께 지원하면 core 작업량이 두 배가 된다.
- 서비스 자체 데이터는 다른 저장소를 써도 되지만, core를 쓰는 서비스는 Postgres 하나를 함께 둔다. 셀프호스트에서는 Postgres 컨테이너 하나가 추가되는 정도다.
- SQLite를 쓰는 서비스(dodok.chat)는 SaaS 준비 시 Postgres로 옮기거나, 서비스 데이터만 SQLite에 두고 core 테이블은 Postgres에 두는 방식 중 하나를 서비스에서 정한다.

#### 2.10.2 저장소별 테넌트 격리 규칙

모든 테넌트 데이터는 `orgId`로 식별할 수 있어야 하고, 접근은 테넌트 컨텍스트(「요청 컨텍스트」)를 거쳐야 한다.

| 저장소 | 규칙 | core 제공 |
|---|---|---|
| PostgreSQL | RLS (「행 수준 보안(RLS)」) | `withTenant()` |
| 오브젝트 스토리지 | 키 접두어 `orgs/{orgId}/` 강제. 외부에는 만료 시간이 있는 서명 URL만 노출 | `storage.forTenant(ctx)`: 접두어를 자동으로 붙이고 경로 탈출(`..`)을 막는 클라이언트 |
| 로컬 파일·Git 저장소 | 디렉터리 `data/orgs/{orgId}/` 아래에만 쓴다 | 같은 `storage` 패키지의 파일 시스템 어댑터 |
| 실시간 채널(WebSocket 등) | 채널 이름 `org:{orgId}:...`. 입장할 때 멤버십과 권한을 확인하고, 멤버에서 제거되면 연결을 끊는다 | `authorizeChannel(ctx, channel)` 헬퍼 |
| 백그라운드 작업 | 작업 데이터에 `orgId` 필수. 작업자는 `withTenant()` 안에서 실행 | `enqueueForTenant()`, 작업자 래퍼 |
| 캐시 | 키 접두어 `org:{orgId}:` | — |
| 외부 호출(LLM, 발송 등) | 요청에 `orgId`를 태그로 붙인다(원가 추적·한도) | platform 게이트웨이 클라이언트 |

#### 2.10.3 서비스 데이터 등록 (TenantDataRegistry)

core는 서비스 데이터의 모양을 모른다. 그래서 서비스가 "조직 데이터를 다루는 방법"을 core에 등록하고, core는 그것을 호출한다.

```ts
registerTenantData({
  name: 'documents',
  export:  (ctx, writer) => { /* 조직 데이터를 내보내기 묶음에 쓴다 */ },
  import:  (ctx, reader) => { /* 내보내기 묶음에서 읽어 넣는다 */ },
  delete:  (ctx)         => { /* 조직 데이터를 영구 삭제한다 */ },
  usage:   (ctx)         => ({ storageBytes: 0, items: 0 }),   // 한도 계산용
})
```

| 호출하는 쪽 | 쓰는 훅 |
|---|---|
| `data-portability` (내보내기·가져오기, 클라우드 ↔ 셀프호스트 이전) | `export`, `import` |
| 조직 영구 삭제 작업 (「라이프사이클」) | `delete` |
| entitlements 한도 계산, 사용량 보고 | `usage` |

- 내보내기 묶음 형식: 등록 이름별 폴더 + `manifest.json`(서비스 이름, 버전, 등록 항목별 스키마 버전). 세부 형식은 `data-portability` 설계에서 정한다.
- 등록되지 않은 테넌트 데이터가 있으면 조직 삭제와 이전이 불완전해진다. 서비스 PR 체크리스트에 "새 테넌트 데이터를 등록했는가"를 넣는다.

#### 2.10.4 DB 밖 데이터의 테스트

- 「테스트」 절의 교차 테넌트 테스트를 스토리지(다른 조직 경로 접근), 실시간 채널(다른 조직 채널 입장), 작업(다른 조직 컨텍스트 실행)까지 넓힌다. core가 이 테스트 키트를 제공하고 서비스는 자기 데이터에 맞춰 실행한다.
- `registerTenantData`의 `export → import` 왕복 테스트: 내보낸 데이터를 빈 인스턴스에 가져와 같은지 확인한다.

#### 2.10.5 서비스에서 정할 것 (이 문서 범위 밖)

- 기존 데이터를 조직 구조로 옮기는 방법(기존 사용자 → 개인 조직 또는 첫 팀 조직)
- 서비스 고유 저장소의 내부 구조(예: 조직별 Git 저장소 배치)
- 실시간 협업 채널의 세부 이름과 권한 매핑

## 3. 권한 모델

### 3.1 네 가지를 분리한다

| 구분 | 질문 | API (제안) |
|---|---|---|
| 인증 | 누구인가 | `auth` 패키지 |
| **권한** | 이 사람이 이 조직에서 이걸 할 수 있는가 | `authorize(ctx, 'member:invite')` |
| entitlements | 이 조직의 플랜이 이걸 허용하는가 (한도) | `entitlements.allows(org, feature)`, `entitlements.limit(org, resource)` |
| 기능 플래그 | 이 기능을 켰는가 (롤아웃) | 기능 플래그 클라이언트 |

- saas-guidelines 「Entitlements」와 「공통 기능 배치」의 「공개」에 있던 entitlements 인터페이스 이름 `can()`은 권한 확인과 헷갈리므로 **`allows()`로 바꾼다**(반영 완료).
- 확인 순서: 인증 → 멤버십 → **권한** → **entitlements** → 실행 → 감사 로그.

### 3.2 권한 이름 규칙

- `resource:action` 형식. Better Auth의 access control 선언(`{ resource: [actions] }`)과 1:1로 대응한다.
- 공통 리소스는 `core`에서 정의하고, 서비스는 자기 리소스를 추가한다.

**공통 리소스와 동작**

| 리소스 | 동작 |
|---|---|
| `organization` | `read`, `update`, `delete`, `transfer` |
| `member` | `read`, `invite`, `update-role`, `remove` |
| `invitation` | `read`, `cancel` |
| `security-policy` | `read`, `update` (2FA·패스키 강제, 세션 만료, IP 허용 목록) |
| `sso` | `manage` (SAML·OIDC 연결) |
| `scim` | `manage` |
| `domain` | `manage` (도메인 검증) |
| `api-key` | `create`, `read`, `revoke` |
| `webhook` | `manage` (고객 웹훅 엔드포인트, ADR-0003 「고객 웹훅」) |
| `audit-log` | `read`, `export` |
| `data` | `export`, `import` |
| `billing` | `read`, `manage` |

### 3.3 기본 역할

역할 위계: `owner`(100) > `admin`(50) > `member`(10) > `guest`(0). 자기보다 낮은 역할만 지정·변경·제거할 수 있다.

| 권한 | owner | admin | member | guest |
|---|:-:|:-:|:-:|:-:|
| organization:read | ✓ | ✓ | ✓ | ✓ |
| organization:update | ✓ | ✓ | | |
| organization:delete, transfer | ✓ | | | |
| member:read | ✓ | ✓ | ✓ | |
| member:invite, update-role, remove | ✓ | ✓ | | |
| invitation:read, cancel | ✓ | ✓ | | |
| security-policy:update, sso:manage, scim:manage, domain:manage | ✓ | ✓ | | |
| api-key:create | ✓ | ✓ | 정책(「조직 정책으로 바뀌는 권한」) | |
| api-key:revoke (타인 토큰) | ✓ | ✓ | | |
| webhook:manage | ✓ | ✓ | | |
| audit-log:read, export | ✓ | ✓ | | |
| data:export | ✓ | ✓ | 정책(「조직 정책으로 바뀌는 권한」) | |
| data:import | ✓ | ✓ | | |
| billing:read | ✓ | ✓ | | |
| billing:manage | ✓ | ✓ | | |

- `guest`: 외부 협업자. 공통 리소스는 조직 이름 정도만 보고, 서비스가 명시적으로 공유한 리소스만 접근한다. seat에서 제외하거나 저가 seat로 계산한다(saas-guidelines 「seat 정의」). 서비스가 쓰지 않으면 비활성화할 수 있다.
- 서비스 고유 리소스(예: `document:create`)의 역할별 매핑은 서비스가 정의한다.

### 3.4 조직 정책으로 바뀌는 권한

일부 권한은 조직 소유자·관리자가 정책으로 범위를 정한다.

| 정책 | 선택지 | 기본값 | 근거 |
|---|---|---|---|
| `policy.dataExport` | `members` \| `admins` | `members` | saas-guidelines 「조직에서 쓰는 경우와 데이터 소유권」 |
| `policy.apiKeyCreate` | `members` \| `admins` | `members` | |

`authorize()`는 역할 매핑에 조직 정책을 적용한 결과로 판단한다.

### 3.5 커스텀 역할

- 첫 버전에서는 **제공하지 않는다**(saas-guidelines 「인증·조직 관리 기본 기능」).
- 역할→권한 매핑은 코드 상수로 두되, 나중에 Better Auth의 동적 접근 제어(DB에 저장한 역할)로 확장할 수 있게 `authorize()` 인터페이스를 유지한다.
- 동적 역할을 쓰게 되면 클라이언트 측 역할 검사가 동작하지 않으므로, UI의 권한 판단도 서버 응답(현재 사용자의 권한 집합)을 기준으로 한다. **처음부터 이 방식으로 만든다.**

### 3.6 API 토큰과 서비스 계정

- API 토큰은 **조직 하나와 생성자에게 묶인다.**
- 토큰 범위(scope)는 생성자의 권한 이하로만 지정할 수 있다. 사용할 때마다 `토큰 범위 ∩ 생성자의 현재 권한`으로 다시 계산한다. 생성자가 조직을 떠나면 토큰은 무효가 된다.
- 사람과 무관하게 지속되어야 하는 연동은 **서비스 계정**(`member.kind = service`)을 만들고 그 계정의 토큰을 쓴다. 서비스 계정은 seat에 포함하지 않고, 개수 한도만 둔다(saas-guidelines 「seat 정의」).

### 3.7 리소스 단위 권한

- `core`는 조직 단위 역할 권한까지만 제공한다.
- 문서별 공유처럼 리소스 단위 접근 제어는 서비스가 구현한다. 이 경우에도 먼저 `authorize()`(조직 단위)를 통과해야 한다.

### 3.8 조직 밖의 권한

| 주체 | 방식 |
|---|---|
| 셀프호스트 인스턴스 관리자 | 사용자 단위 역할(`core."user"`의 `role`이 `admin`). 조직 역할과 별개. `instance-admin` 화면 접근 |
| 운영자(우리) | `platform` 백오피스의 대리 접속만 사용. 조직 멤버로 추가하지 않는다. 대리 접속은 고객 감사 로그에 남긴다(saas-guidelines 「경계 영역」) |

### 3.9 감사 로그 대상

역할 변경, 소유권 이전, 조직 정책 변경, SSO·SCIM·도메인 설정 변경, API 토큰 생성·폐기, 데이터 내보내기·가져오기, 조직 삭제·복구, 대리 접속. 전체 목록과 기록 형식은 ADR-0003.

## 4. 테스트

- **RLS 테스트:** 조직 A 컨텍스트에서 조직 B 데이터를 읽기·쓰기·수정·삭제 시도 → 모두 0건 또는 거부. 새 테넌트 테이블을 추가하면 이 테스트에 자동 포함(RLS 미적용 테이블 탐지 테스트).
- **권한 매트릭스 테스트:** 「기본 역할」의 표를 데이터로 두고, 역할 × 권한 조합 전체를 자동 생성해 검사.
- **위계 테스트:** 관리자가 소유자를 변경·제거할 수 없음, 같은 등급끼리 변경 불가.

## 5. 결과

- 모든 공통 패키지와 서비스는 `withTenant()`와 `authorize()`를 통해서만 테넌트 데이터에 접근한다.
- saas-guidelines 「테넌트 격리」, 「Entitlements」, 「인증·조직 관리 기본 기능」, 「공통 패키지」, 「공통 기능 배치」의 「공개」, 「공통 설계 기준」을 이 문서에 맞게 고쳤다.

## 6. 미정

- fair billing 비활성 기준 일수(saas-guidelines 「seat 정의」)
- 서비스별 고유 리소스와 역할 매핑 (서비스 기획 시)

## 7. 결정 기록

| # | 항목 | 결정 |
|---|---|---|
| 1 | 팀 모델 서비스의 개인 조직 | 만들지 않음(`personalOrg: none`). 온보딩에서 첫 팀 조직을 만들고 체험 시작 |
| 2 | 소유자 수 | 조직당 정확히 1명, 소유권 이전 기능 제공 |
| 3 | 기본 역할 | owner / admin / member / guest 4개 |
| 4 | 커스텀 역할 | 첫 버전 미제공. UI 권한 판단은 처음부터 서버 응답 기준 |
| 5 | 조직 식별 방식 | URL 경로의 조직 slug (`/{orgSlug}/...`) |
| 6 | entitlements 이름 | `can()` → `allows()` |
| 7 | core의 DB 요구 사항 (「core 패키지의 DB 요구 사항」) | PostgreSQL 필수. 서비스 자체 데이터는 다른 저장소 가능 |
