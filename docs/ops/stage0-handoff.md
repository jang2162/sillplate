# sillplate 0단계(기반) 작업 인계

- 작성: 2026-12-08
- 대상: `sillplate` 저장소에서 0단계를 진행하는 사람(또는 에이전트)
- 근거 문서: `docs/guides/saas-guidelines.md`, `docs/adr/0001`~`0006` (모두 결정됨). 이 문서는 요약이며, 내용이 다르면 근거 문서가 우선한다.

## 1. 이름

| 항목 | 값 |
|---|---|
| 저장소 | `github.com/jang2162/sillplate` (공개, MIT, DCO) |
| npm 스코프 | `@sillplate/*` — 첫 배포 전에 npmjs.com에서 org 생성 |
| 문서 속 "core" | 이 저장소(역할 이름). 코드·패키지 이름에는 `sillplate`를 쓴다 |
| 고정 이름 | PostgreSQL 스키마 `core`, `core.schema_migrations`, `core.enable_tenant_rls()` — 패키지 이름과 무관하게 유지 |

## 2. 0단계 범위 (가이드 15.3)

완료 기준: **빈 기준 앱이 로컬 Docker Compose로 실행되고 `/health`, `/ready`, `/api/config`가 응답한다.**

| 순서 | 작업 | 근거 |
|---|---|---|
| 1 | 모노레포 골격: pnpm workspaces + Turborepo, Node 24, TypeScript, `packages/`, `examples/`(기준 앱), `templates/` | ADR-0001, 가이드 11.2 |
| 2 | 도구: oxlint + oxfmt(0.x라 버전 고정), Vitest, changesets(0.x 유지), `LICENSE`(MIT), DCO 봇, Renovate | ADR-0001, 가이드 1장 |
| 3 | CI: 린트·포맷 검사·타입 검사·테스트(Testcontainers로 Postgres 16+), 멀티 아키텍처 이미지 빌드 | ADR-0001 |
| 4 | `@sillplate/config`: Zod 스키마 조각 합치기 `loadConfig({ core:[...], service })`, `_FILE` 변형, 별칭+경고, 오타 경고, 시크릿 가림, `config check`, `.env.example` 생성, `SECRET_ENCRYPTION_KEYS`(AES-256-GCM) 암호화 모듈 | ADR-0004 |
| 5 | `@sillplate/db`: `pg` + Kysely, SQL 마이그레이션 실행기(체크섬, advisory lock, 메이저 건너뛰기 검사), `migrate`·`migrate status`, 서비스 도구 연결 훅, `core.enable_tenant_rls()`, DB 역할(`app_owner`/`app_user`/`app_system`)과 단일 계정 모드, `MIGRATE_ON_START` | ADR-0005, ADR-0002 2.5 |
| 6 | HTTP 어댑터: 프레임워크 중립 핸들러 + Fastify·Hono 어댑터. 예약 경로 `/health`, `/ready`, `/api/config`. 오류는 RFC 9457 + `code` | ADR-0001 3장, ADR-0006 |
| 7 | 관측: pino 로그, OpenTelemetry 기본 계측 | ADR-0001 |
| 8 | 기준 앱(`examples/`) + Docker Compose(앱 + Postgres), Helm 뼈대는 디렉터리·차트 골격만 | 가이드 15.1, 15.3 |

## 3. 0단계에서 꼭 검증할 것

- **Better Auth 테이블을 `core` 스키마에 두는 구성이 동작하는지.** 안 되면 `public` 스키마 + `core_` 테이블 접두어로 바꾸고 ADR-0005를 고친다(ADR-0005 2장).
- 서비스 마이그레이션 도구(Drizzle, Kysely)를 `public` 스키마만 관리하도록 설정할 수 있는지. drizzle-kit은 1.0부터 기본값이 모든 스키마이므로 필터 지정 필수.
- RLS: `FORCE ROW LEVEL SECURITY` + 트랜잭션 단위 `SET LOCAL app.org_id`가 `app_user` 역할에서 교차 테넌트 접근을 막는지 테스트로 확인.

## 4. 0단계에서 하지 않는 것

- 인증·조직 기능(`auth`, `org`) — 1단계
- `platform`, MoR·결제 연동, `saas` 라이브러리 — 4·5단계
- 인프라(IaC, 엣지, 클라우드) — 미결정 20·21·24번 이후
- 기준 앱에서 쓰지 않는 공통 기능

## 5. 저장소에 함께 둘 것

- `docs/adr/`: ADR-0001~0006 복사본. 이후 결정은 이 저장소에서 ADR로 이어서 기록.
- `docs/guides/saas-guidelines.md`: 가이드 복사본(또는 링크).
- `AGENTS.md`: 기존 개인 프로젝트 관례(mise, lefthook, oxc, guideline-manage)를 따른다.
