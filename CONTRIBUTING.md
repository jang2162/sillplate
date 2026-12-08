# 기여 안내

## 개발 환경

```sh
mise trust && mise install
pnpm install
```

패키지 관리자는 pnpm만 씁니다. 커밋 전에 `pnpm fmt`, `pnpm lint`, `pnpm typecheck`, `pnpm test`가 통과해야 합니다.

## DCO

이 저장소는 [Developer Certificate of Origin](https://developercertificate.org/)을 따릅니다. 모든 커밋에 서명(`Signed-off-by`)을 붙입니다.

```sh
git commit -s -m "feat: ..."
```

PR을 열면 DCO 봇이 모든 커밋의 서명을 검사합니다. 서명이 빠졌으면 `git commit --amend -s`(마지막 커밋) 또는 `git rebase --signoff`로 고친 뒤 다시 push합니다.

## 변경 기록

공개 패키지를 바꾸는 PR은 `pnpm changeset`으로 변경 기록을 함께 올립니다. 설계 결정은 `docs/adr/`에 ADR로 남깁니다.
