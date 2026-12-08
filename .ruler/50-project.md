# sillplate

SaaS 서비스들이 함께 쓰는 공통 라이브러리 모노레포입니다. 문서 속 "core"는 이 저장소를 가리키는 역할 이름이고, 코드와 패키지 이름에는 `sillplate`(`@sillplate/*`)를 씁니다.

## 먼저 읽을 문서

1. `docs/ops/stage0-handoff.md` — 0단계(기반) 작업 범위, 순서, 꼭 검증할 것, 하지 않을 것
2. `docs/adr/` — 결정된 설계 (ADR-0001~0008). 요약 문서와 내용이 다르면 ADR이 우선합니다.
   - 0001 기술 스택
   - 0002 테넌트와 권한 모델
   - 0003 이벤트와 감사 로그
   - 0004 설정
   - 0005 DB 마이그레이션
   - 0006 API와 오류
   - 0007 기본 인증 수단과 최초 관리자
   - 0008 0단계 구현 결정
3. `docs/guides/saas-guidelines.md` — 전체 가이드. 장 번호(예: 15.3)는 이 문서를 가리킵니다.

## 작업 규칙

- 새 설계 결정은 `docs/adr/`에 다음 번호(0009~)로 ADR을 추가해 기록합니다.
- 결정을 바꾸면 해당 ADR을 고치고 상태와 날짜를 갱신합니다.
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
| 기준 앱 실행 확인(Compose, 3개 경로가 200) | `REFAPP_HOST_PORT=<빈 포트> SMOKE_PROJECT=<고유 이름> scripts/smoke.sh` |
| 변경 기록 추가 | `pnpm changeset` |
| 지침 생성물 갱신 | `pnpm exec guideline apply` |
