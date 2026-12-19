# 기여 안내

## 개발 환경

```sh
mise trust && mise install
pnpm install
```

패키지 관리자는 pnpm만 씁니다. 커밋 전에 `pnpm fmt`, `pnpm lint`, `pnpm typecheck`, `pnpm test`가 통과해야 합니다.

## DCO

이 저장소는 [Developer Certificate of Origin](https://developercertificate.org/)을 따릅니다. 외부 기여자는 PR의 모든 커밋에 서명(`Signed-off-by`)을 붙입니다. 저장소 멤버의 커밋은 서명을 요구하지 않습니다.

```sh
git commit -s -m "feat: ..."
```

PR을 열면 DCO 봇이 외부 기여자 커밋의 서명을 검사합니다. 서명이 빠졌으면 `git commit --amend -s`(마지막 커밋) 또는 `git rebase --signoff`로 고친 뒤 다시 push합니다.

## 변경 기록

공개 패키지를 바꾸는 PR은 `pnpm changeset`으로 변경 기록을 함께 올립니다. 설계 결정은 `docs/adr/`에 ADR로 남깁니다.

## 릴리스

배포 방식은 [ADR-0009](docs/adr/0009-npm-publishing.md)에 있습니다. `main`에 push되면 Release 워크플로(`.github/workflows/release.yml`)가 돌아 다음 둘 중 하나를 합니다.

- changeset 파일이 있으면 "chore: version packages" PR을 열거나 갱신합니다.
- 그 PR이 병합되어 npm에 없는 버전이 생기면 빌드하고 npm에 배포합니다. 태그와 GitHub Release도 만듭니다. 이 배포는 저장소 변수 `NPM_TRUSTED_PUBLISHING`이 `true`일 때만 돕니다. 꺼져 있으면 배포 잡을 건너뛰고, 실행 요약에 "npm publish skipped" notice가 남습니다.

Version PR은 `GITHUB_TOKEN`이 열고 갱신하기 때문에 CI가 승인 대기로 멈춰 있습니다. PR 병합 상자의 **Approve workflows to run**을 눌러 CI를 돌리고, 통과한 것을 본 뒤 병합합니다. 봇이 PR을 갱신하면 다시 승인합니다. 병합을 막는 설정이 없으므로, 승인하지 않고 병합하면 잡이 하나도 돌지 않은 채 들어갑니다.

npm 토큰은 쓰지 않습니다. 시크릿 `NPM_TOKEN`을 만들지 않습니다.

### 배포가 기대는 설정

릴리스가 멈추면 아래 설정이 그대로인지 확인합니다.

| 자리 | 설정 | 꺼지거나 바뀌면 |
| --- | --- | --- |
| npmjs.com | 조직 `sillplate`가 스코프 `@sillplate`를 가짐 | 새 버전을 올릴 수 없음 |
| GitHub **Settings → Actions → General** | **Allow GitHub Actions to create and approve pull requests** 켬 | Version PR이 열리지 않음 |
| GitHub **Settings → Secrets and variables → Actions → Variables** | `NPM_TRUSTED_PUBLISHING` = `true` | 배포 잡을 건너뛰고 notice만 남음 |
| npmjs.com 패키지 **Settings → Trusted Publisher** | 패키지마다 등록(아래 「trusted publisher 등록」) | 그 패키지의 배포가 인증 오류로 실패 |

### 새 패키지를 처음 올릴 때 (로컬 CLI)

trusted publisher는 npm에 이미 있는 패키지에만 등록할 수 있습니다. 그래서 새 패키지의 첫 버전은 사람이 로컬에서 2FA로 올립니다. 이 버전에는 provenance가 붙지 않습니다(provenance는 CI에서만 만들 수 있습니다).

새 패키지는 다른 패키지와 섞지 않고 Version PR 하나에 혼자 넣습니다. `pnpm changeset publish`는 npm에 없는 버전을 모두 올리므로, 섞으면 다른 패키지까지 provenance 없이 로컬에서 올라갈 수 있습니다. 병합한 뒤에는 **다른 changeset이 `main`에 들어오기 전에 바로** 로컬 배포까지 마칩니다. 그 사이에 새 Version PR까지 병합되면 첫 버전은 npm에 올라가지 않은 채 건너뛰어집니다.

1. Version PR에서 버전과 `CHANGELOG.md`를 확인하고 병합합니다. 새 패키지에는 trusted publisher가 없으므로 Release 워크플로의 `publish` 잡은 인증 오류로 실패합니다. 이때는 정상입니다.
2. 로컬 `main`을 최신으로 맞추고, 낡은 빌드 출력물을 지운 뒤 캐시 없이 빌드합니다. `tsc -b`는 지워진 소스의 옛 출력물을 `dist/`에서 치우지 않고, turbo 캐시는 `dist/`를 통째로 되살립니다. 그대로 두면 옛 파일이 tarball에 섞이고, npm에 올린 버전은 고칠 수 없습니다.

   ```bash
   git pull
   pnpm install --frozen-lockfile
   rm -rf packages/*/dist packages/*/tsconfig.tsbuildinfo
   pnpm build --force
   ```

3. npm에 로그인합니다(2FA). `npm whoami`로 계정을 확인합니다.

   ```bash
   npm login
   npm whoami
   ```

4. TTY가 있는 터미널에서 배포합니다.

   ```bash
   pnpm changeset publish
   ```

   - npm이 2FA를 요구하면 안내(브라우저 인증 링크나 OTP 입력)를 따릅니다.
   - provenance를 켜지 않습니다. `NPM_CONFIG_PROVENANCE=true`나 `~/.npmrc`의 `provenance=true`가 있으면 npm이 "Automatic provenance generation not supported for provider"로 멈춥니다.
   - 성공한 패키지마다 로컬에 태그 `@sillplate/<패키지>@<버전>`을 만듭니다. push는 하지 않고, GitHub Release도 만들지 않습니다.
   - 중간에 실패하면 원인을 고친 뒤 `pnpm changeset publish`를 다시 돌립니다. npm을 다시 확인해 아직 안 올라간 패키지만 올립니다.

5. 패키지가 올라갔는지 확인하고 태그를 push합니다. 워크플로는 이 태그를 나중에 채우지 않습니다. 태그 push는 Release 워크플로를 돌리지 않습니다(`main` 브랜치 push에만 돕니다).

   ```bash
   npm view "@sillplate/<패키지>" version
   git push origin "@sillplate/<패키지>@<버전>"
   ```

   GitHub Release가 필요하면 태그로 손으로 만듭니다. 본문은 그 패키지 `CHANGELOG.md`의 해당 버전 절입니다.

### trusted publisher 등록

trusted publisher 설정은 패키지마다 따로 있고, 새 설정은 **만든 뒤 2일 안에** 그 패키지가 그 설정으로 배포에 성공해야 합니다. 못 하면 만료되어 쓸 수도 고칠 수도 없고, 지우고 새로 만들어야 합니다. 그래서 미리 등록하지 않고, **그 패키지를 워크플로로 처음 올리는 Version PR을 병합하기 직전에** 등록합니다.

1. Version PR마다 병합하기 전에, 버전을 올리는 패키지(`packages/<패키지>/package.json`의 `version`이 바뀐 것) 중 워크플로로 배포된 적이 없는 것을 찾습니다. 아래 명령이 아무것도 출력하지 않는 패키지입니다(provenance가 없다는 뜻입니다).

   ```bash
   npm view "@sillplate/<패키지>" dist.attestations.url
   ```

2. 그 패키지마다 npmjs.com 패키지 **Settings → Trusted Publisher → GitHub Actions**에 다음 값을 넣습니다.
   - **Organization or user**: `jang2162`
   - **Repository**: `sillplate`
   - **Workflow filename**: `release.yml`
   - **Environment name**: 비워 둡니다.
   - **Allowed actions**: `npm publish`를 허용합니다(`npm stage publish`는 늘 허용되고, `npm publish`는 따로 골라야 합니다).
3. Version PR을 병합하고 `pack`·`publish` 잡이 성공하는지 봅니다. npmjs.com 패키지 화면에 **Provenance**가 보여야 합니다.
   - 잡이 성공한 직후에는 `npm view <패키지>@<버전>`이 404로 답할 수 있습니다. 레지스트리에 반영되기까지 패키지마다 몇 분 걸리므로, 실패로 판단하기 전에 잠시 뒤 다시 확인합니다. `publish` 잡 로그의 `Successfully published` 목록과 새 git 태그가 배포 성공의 근거입니다.
   - 인증 오류로 실패했으면 일부 패키지는 이미 올라가 있을 수 있습니다. 등록 값을 고친 뒤 실패한 잡을 다시 실행하면 이미 올라간 패키지는 건너뛰고 나머지만 올립니다.
   - 등록한 지 2일이 지났으면 설정이 만료됐습니다. 지우고 다시 등록한 뒤 다시 실행합니다.
4. (권장) 워크플로 배포가 확인된 패키지마다 **Settings → Publishing access**에서 **Require two-factor authentication and disallow tokens**를 고릅니다. trusted publishing은 OIDC를 쓰므로 영향을 받지 않습니다.
