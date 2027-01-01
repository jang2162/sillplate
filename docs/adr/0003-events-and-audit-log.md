# ADR-0003 이벤트·감사 로그 형식

- 상태: **결정됨** (2026-12-03, 「결정 기록」의 항목 모두 제안대로 확정. 2026-12-26 「운영 로그 공통 규칙」에 오류의 값 추가, 2026-12-27 가리는 자리 개정)
- 날짜: 2026-12-03 (개정 2026-12-26, 2026-12-27)
- 관련: saas-guidelines 「인증·조직 관리 기본 기능」(감사 로그·SIEM), 「공통 기능 배치」의 「공개」(`audit-log`, `webhooks`, `telemetry`), 「경계 영역」, ADR-0001(pg-boss), ADR-0002(「seat 집계와 platform 연동」, 「감사 로그 대상」)

## 1. 맥락

ADR-0002에서 platform으로 보낼 이벤트(`member.added` 등)와 감사 로그 대상을 정했다. 이 기록이 여러 곳으로 흘러가므로 형식과 경로를 하나로 정한다.

기록은 목적이 다른 네 종류로 나눈다.

| 종류 | 누가 보나 | 목적 | 포함 | 저장 |
|---|---|---|---|---|
| **감사 로그** | 고객(조직 관리자) | "누가 언제 무엇을 했나" 증명 | 성공·실패·거부 모두 | 서비스 DB, 변경 불가 |
| **도메인 이벤트** | 시스템(내부 처리, platform, 고객 웹훅) | 상태 변화 통지 | 성공한 변경만 | 아웃박스 → 전달 후 정리 |
| 운영 로그 | 우리(운영자) | 디버깅·장애 대응 | 요청·오류 | 로그 시스템(pino → OTel) |
| 텔레메트리 | 우리 | 셀프호스트 버전 분포 등 | 익명 최소 항목 | saas-guidelines 「텔레메트리 (결정)」 |

이 문서는 앞의 두 가지(감사 로그, 도메인 이벤트)를 다룬다. 운영 로그는 「운영 로그 공통 규칙」만 정한다.

## 2. 이벤트 이름 규칙

- 형식: **`<resource>.<과거형 동사>`**, 소문자, 단어 구분은 `_`.
  - 예: `member.added`, `member.role_changed`, `org.deleted`, `data.exported`, `auth.login_failed`
- 리소스 이름은 ADR-0002 권한의 리소스 이름과 같게 쓴다.
- 권한 이름(`member:invite`, 할 수 있는 일)과 이벤트 이름(`member.invited`, 일어난 사실)은 **구분 기호를 다르게** 해서 섞이지 않게 한다.
- 서비스 고유 이벤트도 같은 규칙을 따른다(예: `document.published`).

## 3. 감사 로그

### 3.1 레코드 구조

```ts
type AuditEvent = {
  id: string            // UUIDv7
  orgId: string | null  // 조직 밖 이벤트(인스턴스 관리 등)는 null
  occurredAt: string    // ISO 8601, UTC
  action: string        // 이벤트 이름 (「이벤트 이름 규칙」)
  outcome: 'success' | 'failure' | 'denied'
  actor: {
    type: 'user' | 'api_key' | 'service_account' | 'scim' | 'system' | 'operator'
    id: string | null
    label: string       // 기록 시점의 이름·이메일 스냅샷 (나중에 계정이 지워져도 남음)
    ip?: string         // 셀프호스트는 설정으로 수집 끄기 가능
    userAgent?: string
  }
  impersonator?: { id: string; label: string }  // 운영자 대리 접속 시 (ADR-0002 「조직 밖의 권한」)
  target?: { type: string; id: string; label: string }
  changes?: Record<string, { before: unknown; after: unknown }>  // 민감 필드는 마스킹
  context: { requestId: string; traceId?: string }
  metadata?: Record<string, unknown>
}
```

### 3.2 기록 대상

ADR-0002 「감사 로그 대상」에 더해 아래를 기록한다.

| 분류 | 이벤트 예 |
|---|---|
| 인증 | `auth.login_succeeded`, `auth.login_failed`, `auth.mfa_enrolled`, `auth.mfa_removed`, `auth.mfa_requested`, `auth.passkey_added`, `auth.session_revoked` |
| 조직·멤버 | `org.updated`, `org.deleted`, `org.restored`, `org.ownership_transferred`, `member.invited`, `member.added`, `member.removed`, `member.role_changed`, `member.deactivated` |
| 보안 설정 | `auth.sign_in_policy_changed`, `security_policy.updated`, `sso.connection_created`, `sso.connection_updated`, `scim.token_rotated`, `domain.verified` |
| 접근 수단 | `api_key.created`, `api_key.revoked`, `webhook.endpoint_created` |
| 데이터 | `data.exported`, `data.imported`, `audit_log.exported` |
| 운영자 | `operator.impersonation_started`, `operator.impersonation_ended` |

**권한 거부(`outcome: denied`)도 기록한다.** 단, 같은 사용자·같은 동작의 반복 거부는 일정 시간 단위로 묶어 한 건으로 남긴다(로그 폭주 방지).

### 3.3 기록하지 않는 것

- 비밀번호, 토큰, API 키 원문, TOTP 비밀값, SSO 인증서 개인 키
- 서비스 데이터의 본문 내용(문서 내용 등). `target.label` 정도의 식별 정보만 남긴다
- `changes`에서 민감 필드는 `"[redacted]"`로 바꾼다. 마스킹 대상 필드 목록은 스키마에 선언한다

### 3.4 기록 방법

- **상태 변경과 같은 트랜잭션에서 기록한다.** 변경이 커밋되면 감사 로그도 반드시 남고, 롤백되면 함께 사라진다.
- 실패·거부 기록은 롤백된 트랜잭션 밖에서 별도로 기록한다.
- 공통 함수 하나로 감사 로그와 도메인 이벤트를 함께 남긴다.

```ts
await record(tx, ctx, {
  action: 'member.role_changed',
  target: { type: 'member', id, label },
  changes: { role: { before: 'member', after: 'admin' } },
  emitEvent: true,   // 도메인 이벤트(아웃박스)도 함께 기록
})
```

### 3.5 변경 불가(append-only)

- 앱 DB 역할 `app_user`는 감사 로그 테이블에 `INSERT`, `SELECT`만 가진다. `UPDATE`, `DELETE` 권한이 없다.
- 조직 단위 RLS를 적용한다(ADR-0002 「행 수준 보안(RLS)」).
- 삭제는 보존 기간이 지난 파티션을 지우는 작업(`app_system`)만 한다.
- 위변조 탐지용 해시 체인(레코드마다 이전 레코드 해시를 포함)은 **첫 버전에서 넣지 않고**, 스키마에 `hash` 컬럼 자리만 남긴다.

### 3.6 저장과 보존

- 테이블은 `occurred_at` 기준 **월 단위 파티션**. 보존 기간이 지난 파티션을 통째로 삭제한다.
- 보존 기간

| 환경 | 기본 보존 기간 |
|---|---|
| 셀프호스트 | 365일 (설정으로 변경·무제한 가능) |
| 클라우드 | 모든 플랜 365일 동일 |

- 조직이 영구 삭제되면(ADR-0002 「라이프사이클」) 그 조직의 감사 로그도 함께 삭제한다.

### 3.7 조회·내보내기·전송

| 기능 | 방식 | 권한 |
|---|---|---|
| 조회 | 화면 + API, 기간·행위자·동작·결과로 필터 | `audit-log:read` |
| 내보내기 | CSV, JSON Lines. 내보내기 자체도 감사 로그에 기록 | `audit-log:export` |
| SIEM 전송 | 웹훅(「고객 웹훅」 형식) 또는 syslog(RFC 5424, TLS) 실시간 전송 | `audit-log:export` |

## 4. 도메인 이벤트

### 4.1 형식: CloudEvents 1.0

내부 처리, platform 전송, 고객 웹훅, SIEM 전송 모두 같은 형식(CloudEvents 1.0, JSON)을 쓴다.

```json
{
  "specversion": "1.0",
  "id": "0193a5c2-7d4e-7b1a-9f00-2c1e5d6a7b8c",
  "source": "/orgs/0193a5c0-1111-7000-8000-000000000001",
  "type": "member.role_changed",
  "time": "2026-12-03T08:00:00Z",
  "subject": "members/0193a5c1-2222-7000-8000-000000000002",
  "datacontenttype": "application/json",
  "dataschema": "https://<서비스 도메인>/schemas/events/member.role_changed/v1.json",
  "orgid": "0193a5c0-1111-7000-8000-000000000001",
  "data": { "memberId": "…", "before": "member", "after": "admin" }
}
```

- `orgid`는 CloudEvents 확장 속성. 라우팅과 필터에 쓴다.
- 서비스 식별(platform 전송 시)은 전송 경로의 인증 정보로 구분한다. 이벤트 본문에 서비스 이름을 넣지 않아 브랜드 간 정보가 섞이지 않게 한다.

### 4.2 스키마와 버전

- 이벤트마다 Zod 스키마를 `core`의 `events` 모듈에 둔다. 여기서 JSON Schema를 생성해 문서와 `dataschema`로 공개한다.
- **필드 추가만 허용**한다(소비자는 모르는 필드를 무시해야 한다).
- 필드 삭제·의미 변경이 필요하면 `dataschema`의 버전을 올리고(`v2`), 이전 버전을 일정 기간 함께 발행한다.

### 4.3 아웃박스와 전달

```
상태 변경 트랜잭션
 ├─ 데이터 변경
 ├─ audit_event INSERT
 └─ outbox_event INSERT   (emitEvent: true일 때)
        │ 커밋 후
        ▼
pg-boss 디스패처
 ├─ 내부 구독자 (예: 알림 이메일 발송)
 ├─ platform 전송 (cloud 모드만, ADR-0002 「seat 집계와 platform 연동」의 이벤트)
 ├─ 고객 웹훅 (아래 「고객 웹훅」 절)
 └─ SIEM 전송 (감사 로그 스트림을 선택한 조직)
```

- **최소 1회 전달(at-least-once).** 소비자는 `id`로 중복을 걸러야 한다.
- 순서: 조직 단위로 `id`(UUIDv7) 순서를 최대한 지키되 보장하지는 않는다. 순서가 중요한 소비자는 `time`과 현재 상태 조회로 판단한다.
- 전달이 끝난 아웃박스 레코드는 7일 뒤 정리한다.

### 4.4 이벤트와 감사 로그의 관계

| 경우 | 감사 로그 | 도메인 이벤트 |
|---|:-:|:-:|
| 조직·멤버·설정 변경 성공 | ✓ | ✓ |
| 로그인 실패, 권한 거부 | ✓ | |
| 데이터 내보내기 | ✓ | ✓ |
| 하루 활성 멤버 집계(`member.activity_rollup`) | | ✓ (platform 전용) |

### 4.5 platform 전송

- cloud 모드에서만 동작한다. 셀프호스트에서는 platform 전송 구독자가 등록되지 않는다.
- 서비스별 자격 증명으로 서명·인증해 전송한다.

### 4.6 운영 로그 공통 규칙

- pino JSON 로그, 모든 로그에 `requestId`, `traceId`, `orgId`(있으면).
- 비밀번호·토큰·쿠키·인증 헤더는 로거 설정에서 자동 마스킹한다.
- 고객 데이터 본문을 로그에 남기지 않는다.
- **오류에 섞인 값도 본문이다.** PostgreSQL 오류의 `detail`은 `Key (email)=(…)`처럼 행의 값을 담고, 질의를 감싼 오류는 매개변수를 문구에 담는다. `createLogger`는 로그에 실린 오류에서 이런 것을 기본으로 뺀다. 이름과 상관없이 보통 객체와 배열 안을 다섯 단계까지 찾는다(2026-12-27 개정: `err`·`error`·`cause` 자리만 보던 것에서 바꿨다). 원인은 SQLSTATE와 제약·테이블·열의 이름, `$1`이 든 SQL, 스택으로 찾는다. **오류는 풀지 않고 그대로 넘긴다.** 앱이 `{ message, stack }`으로 먼저 풀면 로거는 오류인지 알 수 없어 값을 빼지 못한다. 로거를 거치지 않는 출력(콘솔, CLI)에는 `safeError`를 쓴다. 빼지 않으려면 `errorValues: 'keep'`을 코드에 적는다. 환경 변수로 열지 않는다.

## 5. 감사 로그 테이블 (요약)

```sql
CREATE TABLE audit_event (
  id            uuid        NOT NULL,
  org_id        uuid,
  occurred_at   timestamptz NOT NULL,
  action        text        NOT NULL,
  outcome       text        NOT NULL,
  actor         jsonb       NOT NULL,
  impersonator  jsonb,
  target        jsonb,
  changes       jsonb,
  context       jsonb       NOT NULL,
  metadata      jsonb,
  hash          bytea,              -- 해시 체인용 예약 (첫 버전 미사용)
  PRIMARY KEY (occurred_at, id)
) PARTITION BY RANGE (occurred_at);

CREATE INDEX ON audit_event (org_id, occurred_at DESC);
CREATE INDEX ON audit_event (org_id, action, occurred_at DESC);
-- app_user: INSERT, SELECT 만 부여. RLS 적용(org_id).
```

## 6. 고객 웹훅

- 고객이 조직 설정에서 엔드포인트를 등록하고, 받을 이벤트 종류를 고른다.
- 본문은 「형식: CloudEvents 1.0」 절의 형식 그대로다.
- **서명:** Standard Webhooks 규격(`webhook-id`, `webhook-timestamp`, `webhook-signature` 헤더, HMAC-SHA256). 엔드포인트마다 서명 비밀값을 따로 두고 교체할 수 있다.
- **재시도:** 지수 백오프로 최대 3일. 계속 실패하면 엔드포인트를 비활성화하고 관리자에게 알린다.
- **보안:** 사설·예약 IP 대역으로의 전송을 막는다(SSRF 방지). 셀프호스트에서는 설정으로 허용할 수 있다.
- 권한: 새 리소스 `webhook:manage`(owner, admin)를 ADR-0002 권한 목록에 추가한다.
- 셀프호스트와 클라우드 모두 같은 기능. 클라우드에서 전송량이 많아지면 platform의 관리형 전송(예: Svix)으로 바꿀 수 있게 전송부를 어댑터로 둔다.

## 7. 영향

- `core`에 `events`(스키마·이름 규칙), `audit-log`, `webhooks` 패키지를 둔다. saas-guidelines 「구현 로드맵」의 1단계에서 `audit-log`와 `record()`를 먼저 만들고, 웹훅은 3단계에서 만든다.
- ADR-0002 「권한 이름 규칙」과 「기본 역할」의 권한 목록에 `webhook:manage`를 추가했다.
- 개인정보 처리 방침에 감사 로그의 IP·브라우저 정보 수집과 보존 기간(365일)을 적는다.
- saas-guidelines 「인증·조직 관리 기본 기능」, 「보안·컴플라이언스·법무」, 「공통 설계 기준」을 이 문서에 맞게 고쳤다.

## 8. 결정 기록

| # | 항목 | 결정 |
|---|---|---|
| 1 | 이벤트 형식 | CloudEvents 1.0 (내부·platform·웹훅·SIEM 공통) |
| 2 | 이벤트 이름 | `resource.과거형_동사` (권한 이름 `resource:action`과 구분) |
| 3 | 감사 로그의 IP·브라우저 정보 | 저장한다. 셀프호스트는 설정으로 끌 수 있음. 개인정보 처리 방침에 명시 |
| 4 | 감사 로그 보존 기간 | 셀프호스트 기본 365일(변경·무제한 가능), 클라우드 모든 플랜 365일 동일 |
| 5 | 위변조 탐지 | 첫 버전은 DB 권한으로 변경 불가만 보장. 해시 체인은 `hash` 컬럼 자리만 예약 |
| 6 | 고객 웹훅 | 첫 버전에 포함(saas-guidelines 「구현 로드맵」의 3단계). Standard Webhooks 서명 |
