# ADR-0009 npm 배포

- 상태: **결정됨** (2026-12-08, 2026-12-09 첫 배포 인증 개정)
- 날짜: 2026-12-08 (개정 2026-12-09)
- 관련: ADR-0001(릴리스: changesets, 0.x), ADR-0008 「패키지 구성」(소스 조건 `@sillplate/source`)

## 1. 맥락

- `@sillplate/*` 패키지 5개(`config`, `db`, `http`, `telemetry`, `testing`)를 npm에 공개 배포한다. 버전과 변경 기록은 changesets로 관리한다(ADR-0001).
- 배포 인증에 장기 npm 토큰을 두면 유출 시 누구나 새 버전을 올릴 수 있다. npm trusted publishing(OIDC)은 워크플로 실행마다 짧게 사는 자격을 받고, 공개 저장소의 공개 패키지에는 provenance를 저절로 붙인다.
- trusted publisher는 **npm에 이미 있는 패키지**에만 등록할 수 있다(npm 문서 「Trusted publishing for npm packages」, `npm trust` 명령의 Prerequisites). `@sillplate/*`는 아직 npm에 없으므로 첫 배포는 다른 인증이 필요하다.
- 새로 만든 trusted publisher 설정은 **만든 뒤 2일 안에** 그 설정으로 첫 배포에 성공해야 하고, 못 하면 만료되어 쓸 수도 고칠 수도 없다. 그때는 지우고 새로 만든다(npm 문서 「Trusted publishing for npm packages」의 「Trusted publisher configuration expiry」).
- provenance는 지원되는 클라우드 CI/CD(GitHub Actions, GitLab CI/CD)의 클라우드 호스트 러너에서 배포할 때만 만들 수 있다(npm 문서 「Generating provenance statements」: "you must build your package with a supported cloud CI/CD provider using a cloud-hosted runner"). 로컬 배포에는 provenance를 만들 OIDC가 없다.

## 2. 결정

### 2.1 흐름

- `.github/workflows/release.yml`이 `main` push마다 돈다. changesets/action v2의 하위 액션(`select-mode`, `version`, `pack`, `publish`)을 잡으로 나눈다.
  - `plan`: `select-mode`가 모드를 정한다. changeset 파일이 있으면 `version`, 없고 npm에 없는 버전이 있으면 `publish`, 둘 다 아니면 `none`.
  - `version`: "chore: version packages" PR을 열거나 갱신한다. 이 PR을 병합하는 것이 릴리스 승인이다.
  - `pack`: 빌드하고 `changeset pack`으로 tarball을 만든다. `id-token` 권한이 없다.
  - `publish`: `pack`이 만든 tarball만 올리고, 태그와 GitHub Release를 만든다. 이 잡만 `id-token: write`를 갖는다.
- `pack`과 `publish`는 저장소 변수 `NPM_TRUSTED_PUBLISHING`이 `'true'`일 때만 돈다. GitHub Actions 식은 문자열을 대소문자 구분 없이 비교하므로 `TRUE`·`True`도 켠 것으로 본다. 값은 `true`로 넣는다. 변수가 없거나 그 밖의 값이면 두 잡을 건너뛰고 실행은 성공으로 끝난다. `plan`과 `version`은 변수와 상관없이 돈다.
  - 변수가 꺼진 채 모드가 `publish`이면 `plan`이 실행 요약에 notice("npm publish skipped")를 남긴다.
  - 건너뛴 버전은 사라지지 않는다. `select-mode`가 `main` push마다 npm을 다시 보므로, 변수를 켠 뒤 다음 `main` push에서 배포된다.
- 워크플로 기본 권한은 없고(`permissions: {}`), 잡마다 필요한 권한만 연다. 진행 중인 실행은 취소하지 않는다(`cancel-in-progress: false`). 일부 패키지만 올라간 상태를 만들지 않기 위해서다.
- 배포 경로에서는 mise 캐시를 쓰지 않고(`cache: false`), 설치 스크립트를 돌리지 않는다(`--ignore-scripts`). 체크아웃은 자격을 남기지 않는다(`persist-credentials: false`). 커밋·태그는 액션이 GitHub API로 만든다.
- 포크에서는 돌지 않는다(`github.repository` 조건).

### 2.2 인증

- npm 토큰은 어떤 경로에도 쓰지 않는다. GitHub 시크릿 `NPM_TOKEN`을 만들지 않고, 워크플로는 `~/.npmrc`에 토큰 자리를 쓰지 않는다.
- 워크플로 배포는 **trusted publishing(OIDC)** 만 쓴다. 등록할 값은 저장소 `jang2162/sillplate`, 워크플로 파일 `release.yml`, environment 없음, 허용 동작 `npm publish`다.
- **첫 배포는 사람이 로컬 CLI로 한다.** `npm login`(2FA) 뒤 `pnpm changeset publish`를 돌린다. 패키지가 npm에 생겨야 trusted publisher를 등록할 수 있다.
  - 첫 버전에는 provenance가 붙지 않는다(「맥락」 절). 로컬에서 provenance를 켜면(`NPM_CONFIG_PROVENANCE=true`, `~/.npmrc`의 `provenance=true`) npm이 "Automatic provenance generation not supported for provider"로 배포를 멈추므로 켜지 않는다.
  - `changeset publish`는 패키지 디렉터리마다 `pnpm publish`를 부른다. 2FA가 필요하면 첫 패키지에서 대화형으로 다시 시도해 인증을 받는다. 그래서 TTY가 있는 터미널에서 돌린다.
  - 성공한 패키지마다 로컬에 annotated 태그 `<패키지>@<버전>`(예: `@sillplate/config@0.1.0`)을 만들고 push하지 않는다. 사람이 push한다. 공개 패키지의 빠진 태그는 이후 워크플로가 채우지 않는다(changesets는 tag-only 릴리스를 private 패키지에만 만든다).
  - GitHub Release는 만들지 않는다. 필요하면 사람이 태그로 만든다.
- **워크플로 배포로 넘어가기:** 저장소 변수 `NPM_TRUSTED_PUBLISHING`을 `true`로 켜고 계속 켜 둔다. trusted publisher는 패키지마다 따로 있고 새 설정은 만든 뒤 2일 안에 그 패키지가 배포에 성공해야 하므로(「맥락」 절), 다섯 패키지를 한꺼번에 등록하지 않는다. **그 패키지가 처음 들어가는 Version PR을 병합하기 직전에, 그 PR이 버전을 올리는 패키지 중 아직 등록되지 않은 것만** 등록한다. 그래서 다섯 패키지가 모두 한 번씩 워크플로로 배포될 때까지는 Version PR마다 trusted publisher가 없는 패키지가 있는지 확인한다.
  - 대안: 첫 워크플로 릴리스에 다섯 패키지 모두의 changeset을 넣어 한 Version PR로 다섯 개를 함께 등록·검증한다.
- 로컬 첫 배포를 고른 이유: 토큰을 한 번이라도 만들면 2FA를 건너뛰는 자격이 시크릿 저장소에 놓인다. 사람이 2FA로 올리면 그런 자격이 생기지 않는다. 대가로 첫 버전은 로컬에서 빌드되고 provenance가 없으며, 태그 push와 GitHub Release를 사람이 맡는다.
- 워크플로의 `publish` 잡은 `NPM_CONFIG_PROVENANCE=true`를 준다. npm은 공개 저장소·공개 패키지일 때만 provenance를 저절로 켜는데(npm CLI `lib/utils/oidc.js`), 명시하면 그 조건과 상관없이 provenance를 만들고 못 만들면 올리지 않고 실패한다.
- provenance와 trusted publishing은 `package.json`의 `repository.url`이 배포하는 GitHub 저장소와 정확히 맞아야 한다(대소문자 구분). 모든 패키지는 `git+https://github.com/jang2162/sillplate.git`과 `directory`를 갖는다.
- staged publishing(`npm stage publish` 후 사람이 2FA로 승인)은 쓰지 않는다. changesets의 staged publishing은 pnpm 11.3.0 이상을 요구하는데 저장소는 pnpm 10이다. Version PR 병합을 승인 단계로 삼는다.

### 2.3 실제 업로드 도구

- changesets는 pnpm 저장소에서 `pnpm publish <tarball>`(워크플로)이나 패키지 디렉터리의 `pnpm publish`(로컬 첫 배포)를 부르고, pnpm 10은 tarball을 `npm publish`에 넘긴다. 따라서 OIDC 지원 여부는 **PATH의 npm 판**이 정한다. trusted publishing은 npm 11.5.1 이상, Node 22.14.0 이상이 필요하다.
- npm은 `mise.toml`이 고정한 Node에 딸린 판을 쓴다. Node를 바꿀 때 딸린 npm이 11.5.1 이상인지 확인한다(`npm --version`).

### 2.4 배포물

- tarball은 `pnpm pack`이 만든다. `workspace:` 범위를 실제 버전으로 바꾸고, 패키지에 `LICENSE`가 없으면 워크스페이스 루트의 `LICENSE`를 넣는다. 그래서 패키지별 `LICENSE`를 두지 않는다.
- 패키지마다 npm 화면에 보일 `README.md`를 둔다. 링크는 npm에서도 열리도록 GitHub 절대 주소로 쓴다.
- 메타데이터: `description`, `keywords`, `homepage`, `bugs`, `repository`(`directory` 포함), `engines.node >=24`(ADR-0001 런타임).
- 공개 `.d.ts`가 import하는 패키지가 자체 타입을 싣지 않으면, 그 `@types/*` 패키지를 `devDependencies`가 아니라 `dependencies`에 둔다(`@sillplate/db`·`@sillplate/testing`의 `@types/pg`). devDependency면 소비자에게 설치되지 않아 `skipLibCheck: false`에서 TS7016이 난다. 다른 의존성이 같은 `@types/*`를 끌어와 npm이 최상위에 올려 주면 우연히 통과하므로, 확인은 그 패키지만 설치한 소비자로 한다.
- 소스 조건 `@sillplate/source`는 배포된 `exports`에 남는다. 그 대상 `./src/*.ts`는 tarball에 없다.
  - Node와 TypeScript는 소비자가 켠 조건만 본다. 소비자가 이 조건을 켜지 않으면 `types`와 `default`(`dist`)로 해석되어 문제가 없다.
  - 소비자가 `--conditions=@sillplate/source`나 `customConditions`에 이 이름을 넣으면 없는 파일로 해석되어 `ERR_MODULE_NOT_FOUND`가 난다. 이 조건은 이 저장소 안에서 빌드 없이 소스를 보려는 용도이므로 서비스 저장소에서 켜지 않는다.
  - `publishConfig.exports`로 배포본에서 조건을 걷어 내는 방법은 `exports`를 두 벌로 관리하게 해 갈라질 수 있으므로 쓰지 않는다.

### 2.5 사람이 하는 일

배포가 기대는 설정, 새 패키지의 첫 배포, trusted publisher 등록 순서는 `CONTRIBUTING.md` 「릴리스」 절에 둔다.

## 3. 근거

- npm 토큰을 두지 않으면 토큰 유출로 악성 버전이 올라가는 경로가 사라진다. 첫 배포도 토큰 없이 사람의 2FA로 한다.
- 빌드(`pack`)와 업로드(`publish`)를 잡으로 나누면, 의존성 코드와 빌드 스크립트가 도는 잡에는 OIDC 토큰을 받을 권한이 없다.
- Version PR을 두면 무엇이 어떤 버전으로 나가는지 PR에서 검토하고 병합으로 승인한다.

## 4. 영향

- GitHub 저장소 설정 「Allow GitHub Actions to create and approve pull requests」를 켜야 Version PR이 열린다.
- `GITHUB_TOKEN`으로 열거나 갱신한 Version PR에서는 CI(`ci.yml`) 실행이 승인 대기로 만들어지고 잡은 돌지 않는다. 쓰기 권한이 있는 사람이 PR 병합 상자에서 「Approve workflows to run」을 눌러야 돈다(GitHub 문서 「GITHUB_TOKEN」의 「When GITHUB_TOKEN triggers workflow runs」).
- Version PR 커밋은 github-actions[bot] 이름의 `Signed-off-by`를 커밋 메시지에 담는다. DCO GitHub App은 작성자가 Bot인 커밋을 검사하지 않으므로(dcoapp/app `lib/dco.js`) 통과에 필요하지는 않고, 사람 커밋 기준과 맞추려 둔다.
- 변수 `NPM_TRUSTED_PUBLISHING`이 꺼져 있으면 Version PR을 병합해도 아무것도 올라가지 않는다. 실행은 성공으로 끝나고 `plan`의 notice로만 보인다.
- 변수를 켰는데 Version PR이 올리는 패키지 중 trusted publisher가 없거나 만료된 것이 있으면 `publish` 잡이 그 패키지에서 인증 오류로 실패한다. 다른 패키지는 이미 올라가 있을 수 있다(changesets는 의존 순서 묶음 단위로 올리고 실패한 묶음에서 멈추며, 액션은 성공한 패키지의 태그와 GitHub Release를 만든다). 등록한 뒤 실패한 잡을 다시 실행하면 이미 올라간 버전은 건너뛰고 나머지만 올린다(`pack` 산출물은 30일 보존).
- 첫 버전(로컬 배포)에는 provenance가 없다. `npm audit signatures`로 provenance를 확인하는 것은 워크플로로 올린 버전부터다.
- pnpm을 11로 올리면 `pnpm publish`가 npm을 거치지 않는다. 그때 OIDC와 provenance 동작을 다시 확인한다.
- Node를 올려 딸린 npm이 12 이상이 되면, changesets가 pnpm에 넘기는 `--no-git-checks`를 npm이 거부할 수 있다(npm 11.19는 경고만 낸다). 그때 배포 경로를 다시 확인한다.

## 5. 결정 기록

| # | 항목 | 결정 |
|---|---|---|
| 1 | 흐름 | changesets/action v2 하위 액션, Version PR 병합이 릴리스 승인 |
| 2 | 잡 분리 | `plan` → `version` 또는 `pack` → `publish`, `id-token`은 `publish`만 |
| 3 | 인증 | 토큰 없음. 워크플로는 trusted publishing(OIDC)만, 첫 배포는 사람이 로컬 CLI(`pnpm changeset publish`, 2FA)로 한다. 2026-12-09 개정: 첫 배포를 단기 granular token(`NPM_TOKEN`)을 쓴 워크플로 배포에서 로컬 CLI 배포로 바꿨다 |
| 4 | provenance | 워크플로 배포에 `NPM_CONFIG_PROVENANCE=true`. 로컬 첫 배포에는 붙지 않는다. 2026-12-09 개정: 토큰 경로가 없어져 "두 경로 모두"에서 워크플로만으로 바꿨다 |
| 5 | 배포물 | `pnpm pack`, 루트 `LICENSE` 자동 포함, 패키지별 `README.md`, 소스 조건은 남김, 공개 `.d.ts`가 쓰는 `@types/*`는 `dependencies` |
| 6 | staged publishing | 쓰지 않음(pnpm 11.3.0 이상 필요) |
| 7 | 배포 잡 스위치 | 저장소 변수 `NPM_TRUSTED_PUBLISHING == 'true'`일 때만 `pack`·`publish`가 돈다. 꺼져 있으면 건너뛰고 `plan`이 notice를 남긴다(2026-12-09 추가) |
