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
- 그 PR이 병합되어 npm에 없는 버전이 생기면 빌드하고 npm에 배포합니다. 태그와 GitHub Release도 만듭니다.

Version PR은 `GITHUB_TOKEN`이 열기 때문에 CI가 저절로 돌지 않습니다. PR을 닫았다 다시 열어 CI를 돌린 뒤 병합합니다.

### 처음 한 번 준비

1. npm 계정에 2FA를 켭니다.
2. npmjs.com에서 조직 `sillplate`를 만들어 스코프 `@sillplate`를 확보합니다. 이름을 쓸 수 없으면 배포하지 말고 패키지 이름을 다시 정합니다(ADR-0009를 고칩니다).
3. GitHub 저장소 **Settings → Actions → General**에서 **Allow GitHub Actions to create and approve pull requests**를 켭니다.

### 첫 배포

trusted publisher는 npm에 이미 있는 패키지에만 등록할 수 있습니다. 첫 버전은 짧게 사는 토큰으로 같은 워크플로에서 올립니다.

1. Release 워크플로가 `main`에 들어간 뒤 열린 Version PR에서 버전(`0.1.0`)과 `CHANGELOG.md`를 확인합니다. 아직 병합하지 않습니다.
2. npmjs.com **Access Tokens → Generate New Token**으로 granular access token을 만듭니다.
   - **Bypass two-factor authentication**: 켭니다(CI에서는 OTP를 넣을 수 없습니다).
   - **Packages and scopes**: **Read and write (publish and stage)**, **Only select packages and scopes**에서 `@sillplate`를 고릅니다.
   - **Expiration**: 가장 짧게(1일) 둡니다.
3. GitHub 저장소 **Settings → Secrets and variables → Actions**에 시크릿 `NPM_TOKEN`으로 넣습니다.
4. Version PR을 병합합니다. Release 워크플로의 `publish` 잡이 다섯 패키지를 올립니다.
5. 확인합니다.

   ```bash
   npm view @sillplate/config version
   npm audit signatures
   ```

   `npm audit signatures`는 이 패키지들을 설치한 프로젝트에서 돌립니다. npmjs.com 패키지 화면에 **Provenance**가 보여야 합니다.

6. 시크릿 `NPM_TOKEN`을 지우고, npmjs.com에서 토큰을 폐기(**Delete**)합니다.

### trusted publisher 등록

새 trusted publisher 설정은 2일 안에 그 설정으로 배포에 성공하지 못하면 만료됩니다. 다음 릴리스의 Version PR을 병합하기 직전에 등록합니다.

1. 다섯 패키지(`config`, `db`, `http`, `telemetry`, `testing`)마다 npmjs.com 패키지 **Settings → Trusted Publisher → GitHub Actions**에 다음 값을 넣습니다.
   - **Organization or user**: `jang2162`
   - **Repository**: `sillplate`
   - **Workflow filename**: `release.yml`
   - **Environment name**: 비워 둡니다.
   - **Allowed actions**: `npm publish`를 허용합니다(기본값은 `npm stage publish`만 허용합니다).
2. Version PR을 병합하고 `publish` 잡이 성공하는지 봅니다. 등록 전에 병합해 인증 오류로 실패했다면 등록 뒤 실패한 잡을 다시 실행합니다.
3. 배포가 확인되면 패키지마다 **Settings → Publishing access**에서 **Require two-factor authentication and disallow tokens**를 고릅니다.
