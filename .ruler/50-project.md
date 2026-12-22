# sillplate

SaaS 서비스들이 함께 쓰는 공통 라이브러리 모노레포입니다. 문서 속 "core"는 이 저장소를 가리키는 역할 이름이고, 코드와 패키지 이름에는 `sillplate`(`@sillplate/*`)를 씁니다.

## 작업 규칙

- 설계는 `docs/adr/`의 ADR이 정본입니다. 가이드나 요약 문서와 내용이 다르면 ADR이 우선합니다.
- `docs/guides/saas-guidelines.md`와 ADR은 장 번호가 아니라 절 제목으로 가리킵니다.
- 새 설계 결정은 `docs/adr/`에 다음 번호(0010~)로 ADR을 추가해 기록하고, `.ruler/90-reference.md`에 그 ADR을 언제 읽는지 한 줄을 더합니다.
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
| 생성물(`.env.example`, 설정 문서) 갱신 | `pnpm gen`. 바뀐 생성물은 설정 스키마와 함께 커밋한다(CI가 다시 돌려 커밋된 것과 다르면 실패시킨다) |
| 빌드 | `pnpm build` |
| 워크플로 린트 | `mise exec aqua:rhysd/actionlint@1.7.12 shellcheck@0.11.0 -- actionlint .github/workflows/*.yml` |
| 기준 앱 실행 확인(Compose, 3개 경로가 200) | `REFAPP_HOST_PORT=<빈 포트> SMOKE_PROJECT=<고유 이름> scripts/smoke.sh` |
| 변경 기록 추가 | `pnpm changeset` (대화형이라 에이전트는 `.changeset/<이름>.md`에 frontmatter `'<패키지>': patch`(깨지는 변경은 `minor`)와 본문을 직접 쓴다) |
| 지침 생성물 갱신 | `pnpm exec guideline apply` |
