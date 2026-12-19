# base 바꿈

## README는 ADR도 링크할 수 있다

바꾸는 절: `base/11-docs-layout.md` 「README 는 안정 문서만 링크하고, 에이전트가 읽을 정본은 지침의 색인이 가리킨다」

README와 패키지 README는 `docs/guides/`, `docs/manual/`과 함께 `docs/adr/`도 링크할 수 있다. ADR은 지우지 않는 문서라 죽은 링크가 남지 않는다. 지워질 문서(`docs/ops/`, `docs/superpowers/`, `.superpowers/`)를 링크하지 않는 것과 지침 색인 규칙은 원본대로 지킨다.
