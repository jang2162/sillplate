# sillplate

SaaS 서비스들이 함께 쓰는 공통 라이브러리 모노레포입니다. 문서 속 "core"는 이 저장소를 가리키는 역할 이름이고, 코드와 패키지 이름에는 `sillplate`(`@sillplate/*`)를 씁니다.

## 먼저 읽을 문서

1. `docs/adr/` — 결정된 설계 (ADR-0001~0009). 요약 문서와 내용이 다르면 ADR이 우선합니다.
   - 0001 기술 스택
   - 0002 테넌트와 권한 모델
   - 0003 이벤트와 감사 로그
   - 0004 설정
   - 0005 DB 마이그레이션
   - 0006 API와 오류
   - 0007 기본 인증 수단과 최초 관리자
   - 0008 0단계 구현 결정
   - 0009 npm 배포
2. `docs/guides/saas-guidelines.md` — 전체 가이드. 가이드는 장 번호가 아니라 절 제목으로 가리킵니다.
3. `docs/guides/service-setup.md` — 서비스 저장소를 세우는 순서. 패키지의 공개 export·CLI 명령·`templates/`를 바꿀 때 이 가이드의 코드 조각과 설명도 함께 고칩니다.
4. `docs/guides/configuration.md` — core 공통 환경 변수를 더하거나 바꿀 때. `pnpm gen`이 만드는 생성물이라 직접 고치지 않고 설정 스키마를 고칩니다.

## 작업 규칙

- 새 설계 결정은 `docs/adr/`에 다음 번호(0010~)로 ADR을 추가해 기록합니다.
- 결정을 바꾸면 해당 ADR을 고치고 상태와 날짜를 갱신합니다. ADR은 「문서는 지금을 말한다」 규칙의 예외로 개정 이력을 남깁니다: 상태 줄에 `(<원래 날짜>, <날짜> <무엇> 개정)`, 「결정 기록」 표의 그 행에 `<날짜> 개정: <이전 결정>에서 <새 결정>으로 바꿨다`를 씁니다.
- 고정 이름은 바꾸지 않습니다: PostgreSQL 스키마 `core`, `core.schema_migrations`, `core.enable_tenant_rls()`.
- 개인 프로젝트 관례(mise, lefthook, oxc, guideline-manage)를 따릅니다.

## 검증·실행 명령

저장소 루트에서 `pnpm`으로 돌립니다. Testcontainers 테스트에는 Docker가 필요합니다.

`/var/run/docker.sock`이 없는 Docker 환경(colima 등)에서는 `DOCKER_HOST`를 그 환경의 소켓으로 주고 `TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE=/var/run/docker.sock`을 함께 줘야 Testcontainers 테스트가 돕니다(colima 예: `DOCKER_HOST=unix://$HOME/.colima/default/docker.sock`).

| 하려는 일 | 명령 |
| --- | --- |
| 포맷 확인·적용 | `pnpm fmt:check` · `pnpm fmt` |
| 린트 | `pnpm lint` |
| 타입 검사(소스와 테스트) | `pnpm typecheck` |
| 테스트 | `pnpm test` (실행된 파일·테스트 개수를 출력에서 확인) |
| 생성물(`.env.example`, 설정 문서) 갱신 | `pnpm gen` 뒤 `git status --porcelain`이 비어 있어야 함 |
| 빌드 | `pnpm build` |
| 워크플로 린트 | `mise exec aqua:rhysd/actionlint@1.7.12 shellcheck@0.11.0 -- actionlint .github/workflows/*.yml` |
| 기준 앱 실행 확인(Compose, 3개 경로가 200) | `REFAPP_HOST_PORT=<빈 포트> SMOKE_PROJECT=<고유 이름> scripts/smoke.sh` |
| 변경 기록 추가 | `pnpm changeset` (대화형이라 에이전트는 `.changeset/<이름>.md`에 frontmatter `'<패키지>': patch`와 본문을 직접 쓴다) |
| 지침 생성물 갱신 | `pnpm exec guideline apply` |
