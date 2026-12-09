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

## 릴리스

배포 방식은 [ADR-0009](docs/adr/0009-npm-publishing.md)에 있습니다. `main`에 push되면 Release 워크플로(`.github/workflows/release.yml`)가 돌아 다음 둘 중 하나를 합니다.

- changeset 파일이 있으면 "chore: version packages" PR을 열거나 갱신합니다.
- 그 PR이 병합되어 npm에 없는 버전이 생기면 빌드하고 npm에 배포합니다. 태그와 GitHub Release도 만듭니다. 이 배포는 저장소 변수 `NPM_TRUSTED_PUBLISHING`이 `true`일 때만 돕니다. 꺼져 있으면 배포 잡을 건너뛰고, 실행 요약에 "npm publish skipped" notice가 남습니다.

Version PR은 `GITHUB_TOKEN`이 열기 때문에 CI가 저절로 돌지 않습니다. PR을 닫았다 다시 열어 CI를 돌린 뒤 병합합니다.

npm 토큰은 쓰지 않습니다. 시크릿 `NPM_TOKEN`을 만들지 않습니다.

### 처음 한 번 준비

1. npm 계정에 2FA를 켭니다.
2. npmjs.com에서 조직 `sillplate`를 만들어 스코프 `@sillplate`를 확보합니다. 이름을 쓸 수 없으면 배포하지 말고 패키지 이름을 다시 정합니다(ADR-0009를 고칩니다).
3. GitHub 저장소 **Settings → Actions → General**에서 **Allow GitHub Actions to create and approve pull requests**를 켭니다.
4. 저장소 변수 `NPM_TRUSTED_PUBLISHING`은 아직 만들지 않습니다. 첫 배포는 로컬에서 합니다.

### 첫 배포 (로컬 CLI)

trusted publisher는 npm에 이미 있는 패키지에만 등록할 수 있습니다. 첫 버전은 사람이 로컬에서 2FA로 올립니다. 이 버전에는 provenance가 붙지 않습니다(provenance는 CI에서만 만들 수 있습니다).

1. Version PR에서 버전과 `CHANGELOG.md`를 확인하고 병합합니다. 변수가 꺼져 있으므로 Release 워크플로는 배포 잡을 건너뛰고 notice만 남깁니다.
2. 로컬 `main`을 최신으로 맞추고 빌드합니다.

   ```bash
   git pull
   pnpm install --frozen-lockfile
   pnpm build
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

   - npm에 없는 버전인 다섯 패키지를 의존 순서대로 올립니다.
   - 첫 패키지에서 npm이 2FA를 요구하면 안내(브라우저 인증 링크나 OTP 입력)를 따릅니다. 브라우저 화면에 일정 시간 2FA를 건너뛰는 선택지가 있으면 켭니다. 그래야 나머지 패키지에서 다시 묻지 않습니다.
   - `--otp <코드>`로 코드를 미리 줄 수도 있지만, 다섯 패키지를 올리는 동안 코드가 만료될 수 있습니다. 대화형 인증을 씁니다.
   - provenance를 켜지 않습니다. `NPM_CONFIG_PROVENANCE=true`나 `~/.npmrc`의 `provenance=true`가 있으면 npm이 "Automatic provenance generation not supported for provider"로 멈춥니다.
   - 성공한 패키지마다 로컬에 태그 `@sillplate/<패키지>@<버전>`을 만듭니다. push는 하지 않고, GitHub Release도 만들지 않습니다.

5. 다섯 패키지가 올라갔는지 확인합니다.

   ```bash
   for p in config db http telemetry testing; do npm view "@sillplate/$p" version; done
   ```

6. 태그를 push합니다. 워크플로는 이 태그를 나중에 채우지 않습니다. 태그 push는 Release 워크플로를 돌리지 않습니다(`main` 브랜치 push에만 돕니다).

   ```bash
   git tag --points-at HEAD
   git push origin $(git tag --points-at HEAD)
   ```

   GitHub Release가 필요하면 태그마다 손으로 만듭니다. 본문은 그 패키지 `CHANGELOG.md`의 해당 버전 절입니다.

### 워크플로 배포로 넘어가기 (trusted publisher)

새 trusted publisher 설정은 **만든 뒤 2일 안에** 그 설정으로 배포에 성공해야 합니다. 못 하면 만료되어 쓸 수도 고칠 수도 없고, 지우고 새로 만들어야 합니다. 그래서 첫 배포 직후가 아니라 **다음 릴리스의 Version PR을 병합하기 직전에** 등록합니다.

1. 다음 릴리스의 Version PR이 열리면 내용을 확인합니다. 아직 병합하지 않습니다.
2. 다섯 패키지(`config`, `db`, `http`, `telemetry`, `testing`)마다 npmjs.com 패키지 **Settings → Trusted Publisher → GitHub Actions**에 다음 값을 넣습니다.
   - **Organization or user**: `jang2162`
   - **Repository**: `sillplate`
   - **Workflow filename**: `release.yml`
   - **Environment name**: 비워 둡니다.
   - **Allowed actions**: `npm publish`를 허용합니다(`npm stage publish`는 늘 허용되고, `npm publish`는 따로 골라야 합니다).
3. GitHub 저장소 **Settings → Secrets and variables → Actions → Variables**에 저장소 변수 `NPM_TRUSTED_PUBLISHING`을 값 `true`로 만듭니다.
4. Version PR을 병합하고 `pack`·`publish` 잡이 성공하는지 봅니다. npmjs.com 패키지 화면에 **Provenance**가 보여야 합니다.
   - 인증 오류로 실패했으면 등록 값을 고친 뒤 실패한 잡을 다시 실행합니다. 아무것도 올라가지 않은 상태입니다.
   - 등록한 지 2일이 지났으면 설정이 만료됐습니다. 지우고 다시 등록한 뒤 다시 실행합니다.
5. (권장) 워크플로 배포가 확인되면 패키지마다 **Settings → Publishing access**에서 **Require two-factor authentication and disallow tokens**를 고릅니다. trusted publishing은 OIDC를 쓰므로 영향을 받지 않습니다.
