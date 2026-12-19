# ADR-0001 기술 스택

- 상태: 결정됨
- 날짜: 2026-12-03
- 관련: saas-guidelines 「인증 구현체」, 「공통 설계 기준」

## 1. 맥락

- 공통 패키지(`core`)와 각 서비스는 같은 언어로 만든다.
- 셀프호스트가 기본이므로 **서비스 하나 = 컨테이너 하나 + Postgres 하나**로 운영할 수 있어야 한다. Redis 같은 추가 의존성을 필수로 두지 않는다(saas-guidelines 「AWS 인프라」의 「원칙」).
- 앱 코드는 특정 클라우드나 실행 환경에 묶이지 않아야 한다(saas-guidelines 「AWS 인프라」의 「원칙」, 「대안 클라우드」).
- 인터페이스를 먼저 확정하고 구현한다(saas-guidelines 「진행 원칙」).
- 저장소와 의존성은 MIT 원칙에 맞게 허용형 라이선스를 우선한다(saas-guidelines 「라이선스·오픈소스 정책」).

## 2. 결정

| 영역 | 선택 | 비고 |
|---|---|---|
| 언어 | **TypeScript** (strict, ESM) | 백엔드·프론트엔드·공통 패키지 통일 |
| 런타임 | Node.js 24 LTS | 셀프호스트 환경에서 가장 무난. Bun은 나중에 검토 |
| 인증 | **Better Auth** (organization, SSO, SCIM, 2FA, passkey 플러그인) | saas-guidelines 「인증 구현체」에서 확정. 고객용 SSO 설정 화면은 `auth-enterprise`에서 직접 구현 |
| 검증·스키마 | Zod 4 | API 입력, 설정, 폼 검증을 하나로 통일 |
| API 계약 | Zod 스키마에서 OpenAPI 문서 생성 | 스키마 하나에서 타입·검증·문서를 함께 얻는다. 생성 도구는 백엔드 프레임워크 결정 시 정함 |
| DB | PostgreSQL 16 이상 | 테넌트 격리는 RLS(saas-guidelines 「테넌트 격리」) |
| 잡 큐 | pg-boss | Postgres 기반, Node 22.12 이상·PostgreSQL 13 이상 필요. 작업 등록을 앱의 DB 쓰기와 같은 트랜잭션으로 처리 가능 |
| 모노레포 | pnpm workspaces + Turborepo | `sillplate` 저장소 (core), 패키지 스코프 `@sillplate/*` |
| 릴리스 | changesets | SemVer, 첫 서비스 출시 전까지 0.x |
| 린트 | **Oxlint** (oxc) | 타입 정보 기반 린트(tsgolint) 포함. 저장소 전체 공통 설정 |
| 포맷 | **Oxfmt** (oxc) | Prettier 호환 포매터. 아직 0.x(베타)이므로 버전을 고정하고 Renovate로 업데이트를 확인한다 |
| 테스트 | Vitest(단위), Testcontainers(Postgres·Keycloak 통합), Playwright(E2E) | SSO·SCIM은 Keycloak 컨테이너를 테스트 IdP로 사용 |
| 로깅·관측 | pino + OpenTelemetry SDK | saas-guidelines 「AWS 인프라」의 「원칙」 |
| 이메일 템플릿 | React Email | `mailer` 패키지 |
| UI 스타일 | Tailwind CSS + 공통 컴포넌트(`ui` 패키지) | 브랜드별 테마는 디자인 토큰으로 교체(saas-guidelines 「브랜드별로 나뉘는 것과 공용인 것」) |
| 컨테이너 | Node 24 slim 기반, amd64·arm64 멀티 아키텍처 | Arm 서버(Graviton, Ampere 등) 대응 |

## 3. 서비스가 고르는 것 (결정, 2026-12-07)

아래 세 가지는 **서비스마다 자유롭게 고른다.** core는 이 선택과 무관하게 동작하도록 만든다.

| 항목 | 서비스 | core의 대응 |
|---|---|---|
| 백엔드 웹 프레임워크 | 자유 (현재 Fastify, Hono) | 핵심 로직은 프레임워크 중립, **Fastify·Hono 어댑터** 제공. Better Auth는 둘 다 지원 |
| 프론트엔드 | 자유 (현재 5개 서비스 모두 React) | core UI(`saas` headless 등)는 **React 기준**. 상태 저장소는 React 비의존(saas-guidelines 「`saas` headless 라이브러리」) |
| DB 접근 라이브러리·마이그레이션 도구 | 자유 (현재 Drizzle, Kysely) | core 내부는 **`pg` + Kysely**, core 마이그레이션은 ORM 무관 SQL 파일, core 테이블은 `core` 스키마(ADR-0005) |

새로 고를 때 확인할 조건:
- Better Auth가 공식 지원하는가(프레임워크 통합)
- Zod 스키마에서 OpenAPI 문서를 생성할 수 있는가(ADR-0006)
- 마이그레이션 도구를 `public` 스키마로 제한할 수 있는가(ADR-0005)
- 셀프호스트에서 컨테이너 하나로 백엔드와 프론트엔드를 함께 서빙할 수 있는가
- 빌드 시점에 설정값을 넣지 않아도 되는가(ADR-0004)
- 라이선스가 허용형인가

## 4. 근거

- **TypeScript + Better Auth:** 조직, SAML·OIDC SSO, SCIM, 2FA, 패스키를 한 라이브러리에서 제공해 1~2단계 구현량이 가장 적다. 라이브러리 방식이라 인증 내장 모드(saas-guidelines 「인증 배포 구조」)와 단일 사용자 모드(「셀프호스트 (개인 모델 서비스)」)에 맞는다.
- **Postgres 기반 잡 큐:** 셀프호스트에 메시지 브로커를 추가로 요구하지 않는다. 작업 등록과 데이터 변경을 같은 트랜잭션으로 묶을 수 있다.
- **Zod 단일 스키마:** 공통 패키지와 서비스 사이, 서비스와 `platform` 사이의 계약이 어긋나지 않게 한다.
- **멀티 아키텍처 이미지:** 저가 Arm 서버와 셀프호스트 사용자의 다양한 환경에 대응한다.
- **oxc(Oxlint + Oxfmt):** 린트와 포맷을 한 도구 체인으로 통일하고, 모노레포 전체에서 빠르게 돈다. Oxfmt는 Prettier와 호환되므로, 안정판 전에 문제가 생기면 Prettier로 바로 되돌릴 수 있다.

## 5. 영향

- saas-guidelines 「인증 구현체」를 **결정됨(Better Auth)** 으로 바꾼다.
- saas-guidelines 「구현 로드맵」의 0단계(기반) 작업을 바로 시작할 수 있다.

## 6. 미정

- 없음. 프레임워크·프론트엔드·DB 접근 라이브러리는 「서비스가 고르는 것」 절에 따라 서비스가 고른다.
