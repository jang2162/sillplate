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

### 처음 한 번 준비

1. npm 계정에 2FA를 켭니다.
2. npmjs.com에서 조직 `sillplate`를 만들어 스코프 `@sillplate`를 확보합니다. 이름을 쓸 수 없으면 배포하지 말고 패키지 이름을 다시 정합니다(ADR-0009를 고칩니다).
3. GitHub 저장소 **Settings → Actions → General**에서 **Allow GitHub Actions to create and approve pull requests**를 켭니다.
4. 저장소 변수 `NPM_TRUSTED_PUBLISHING`은 아직 만들지 않습니다. 첫 배포는 로컬에서 합니다.

### 첫 배포 (로컬 CLI)

trusted publisher는 npm에 이미 있는 패키지에만 등록할 수 있습니다. 첫 버전은 사람이 로컬에서 2FA로 올립니다. 이 버전에는 provenance가 붙지 않습니다(provenance는 CI에서만 만들 수 있습니다).

첫 Version PR을 병합한 뒤에는 **다른 changeset이 `main`에 들어오기 전에 바로** 로컬 배포까지 마칩니다. 그 사이에 changeset이 들어오면 워크플로가 새 Version PR을 열고, 그것까지 병합되면 첫 버전은 npm에 올라가지 않은 채 건너뛰어집니다.

1. Version PR에서 버전과 `CHANGELOG.md`를 확인하고 병합합니다. 변수가 꺼져 있으므로 Release 워크플로는 배포 잡을 건너뛰고 notice만 남깁니다.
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

   - npm에 없는 버전인 다섯 패키지를 의존 순서대로 올립니다.
   - 첫 패키지에서 npm이 2FA를 요구하면 안내(브라우저 인증 링크나 OTP 입력)를 따릅니다. 브라우저 화면에 일정 시간 2FA를 건너뛰는 선택지가 있으면 켭니다. 그래야 나머지 패키지에서 다시 묻지 않습니다.
   - `--otp <코드>`로 코드를 미리 줄 수도 있지만, 다섯 패키지를 올리는 동안 코드가 만료될 수 있습니다. 대화형 인증을 씁니다.
   - provenance를 켜지 않습니다. `NPM_CONFIG_PROVENANCE=true`나 `~/.npmrc`의 `provenance=true`가 있으면 npm이 "Automatic provenance generation not supported for provider"로 멈춥니다.
   - 성공한 패키지마다 로컬에 태그 `@sillplate/<패키지>@<버전>`을 만듭니다. push는 하지 않고, GitHub Release도 만들지 않습니다.
   - 중간에 실패하면 원인을 고친 뒤 `pnpm changeset publish`를 다시 돌립니다. npm을 다시 확인해 아직 안 올라간 패키지만 올립니다.

5. 다섯 패키지가 올라갔는지 확인합니다.

   ```bash
   for p in config db http telemetry testing; do npm view "@sillplate/$p" version; done
   ```

6. 태그를 push합니다. 워크플로는 이 태그를 나중에 채우지 않습니다. 태그 push는 Release 워크플로를 돌리지 않습니다(`main` 브랜치 push에만 돕니다). 아래 `0.1.0`은 첫 Version PR이 정한 버전입니다. Version PR이 다른 버전을 보이면 그 버전으로 바꿉니다. 첫 명령이 다섯 개를 보여 주는지 확인한 뒤 push합니다.

   ```bash
   git tag -l '@sillplate/*@0.1.0'
   git push origin $(git tag -l '@sillplate/*@0.1.0')
   ```

   GitHub Release가 필요하면 태그마다 손으로 만듭니다. 본문은 그 패키지 `CHANGELOG.md`의 해당 버전 절입니다.

### 워크플로 배포로 넘어가기 (trusted publisher)

trusted publisher 설정은 패키지마다 따로 있고, 새 설정은 **만든 뒤 2일 안에** 그 패키지가 그 설정으로 배포에 성공해야 합니다. 못 하면 만료되어 쓸 수도 고칠 수도 없고, 지우고 새로 만들어야 합니다. 그래서 다섯 패키지를 한꺼번에 등록하지 않고, **그 패키지가 처음 들어가는 Version PR을 병합하기 직전에, 그 PR이 버전을 올리는 패키지 중 아직 등록되지 않은 것만** 등록합니다.

1. 첫 배포 뒤 처음 열린 Version PR에서 버전을 올리는 패키지(`packages/<패키지>/package.json`의 `version`이 바뀐 것)를 확인합니다. 아직 병합하지 않습니다.
2. 그 패키지마다 npmjs.com 패키지 **Settings → Trusted Publisher → GitHub Actions**에 다음 값을 넣습니다.
   - **Organization or user**: `jang2162`
   - **Repository**: `sillplate`
   - **Workflow filename**: `release.yml`
   - **Environment name**: 비워 둡니다.
   - **Allowed actions**: `npm publish`를 허용합니다(`npm stage publish`는 늘 허용되고, `npm publish`는 따로 골라야 합니다).
3. GitHub 저장소 **Settings → Secrets and variables → Actions → Variables**에 저장소 변수 `NPM_TRUSTED_PUBLISHING`을 값 `true`로 만듭니다. 한 번 켜면 계속 켜 둡니다.
4. Version PR을 병합하고 `pack`·`publish` 잡이 성공하는지 봅니다. npmjs.com 패키지 화면에 **Provenance**가 보여야 합니다.
   - 잡이 성공한 직후에는 `npm view <패키지>@<버전>`이 404로 답할 수 있습니다. 레지스트리에 반영되기까지 패키지마다 몇 분 걸리므로, 실패로 판단하기 전에 잠시 뒤 다시 확인합니다. `publish` 잡 로그의 `Successfully published` 목록과 새 git 태그가 배포 성공의 근거입니다.
   - 인증 오류로 실패했으면 일부 패키지는 이미 올라가 있을 수 있습니다. 등록 값을 고친 뒤 실패한 잡을 다시 실행하면 이미 올라간 패키지는 건너뛰고 나머지만 올립니다.
   - 등록한 지 2일이 지났으면 설정이 만료됐습니다. 지우고 다시 등록한 뒤 다시 실행합니다.
5. 이후 Version PR마다 병합하기 전에 **이 PR이 버전을 올리는 패키지 중 trusted publisher가 없는 것이 있는지** 확인합니다(npmjs.com 패키지 **Settings**, 또는 `npm trust list <패키지>`). 있으면 2단계처럼 그 패키지만 등록한 뒤 병합합니다. 다섯 패키지가 모두 한 번씩 워크플로로 배포되면 이 확인은 끝납니다.
6. (권장) 워크플로 배포가 확인된 패키지마다 **Settings → Publishing access**에서 **Require two-factor authentication and disallow tokens**를 고릅니다. trusted publishing은 OIDC를 쓰므로 영향을 받지 않습니다.

다섯 패키지를 한 번에 넘기고 싶으면, 첫 워크플로 릴리스에 다섯 패키지 모두에 대한 changeset을 넣어 Version PR 하나가 다섯 개를 다 올리게 한 뒤 다섯 개를 함께 등록해도 됩니다.
