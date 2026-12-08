# ADR-0009 npm 배포

- 상태: **결정됨** (2026-12-08)
- 날짜: 2026-12-08
- 관련: ADR-0001(릴리스: changesets, 0.x), ADR-0008 「패키지 구성」(소스 조건 `@sillplate/source`)

## 1. 맥락

- `@sillplate/*` 패키지 5개(`config`, `db`, `http`, `telemetry`, `testing`)를 npm에 공개 배포한다. 버전과 변경 기록은 changesets로 관리한다(ADR-0001).
- 배포 인증에 장기 npm 토큰을 두면 유출 시 누구나 새 버전을 올릴 수 있다. npm trusted publishing(OIDC)은 워크플로 실행마다 짧게 사는 자격을 받고, 공개 저장소의 공개 패키지에는 provenance를 저절로 붙인다.
- trusted publisher는 **npm에 이미 있는 패키지**에만 등록할 수 있다(npm 문서 「Trusted publishing for npm packages」, `npm trust` 명령의 Prerequisites). `@sillplate/*`는 아직 npm에 없으므로 첫 배포는 다른 인증이 필요하다.
- 새로 만든 trusted publisher 설정은 **2일 안에** 그 설정으로 첫 배포에 성공해야 하고, 못 하면 만료된다.

## 2. 결정

### 2.1 흐름

- `.github/workflows/release.yml`이 `main` push마다 돈다. changesets/action v2의 하위 액션(`select-mode`, `version`, `pack`, `publish`)을 잡으로 나눈다.
  - `plan`: `select-mode`가 모드를 정한다. changeset 파일이 있으면 `version`, 없고 npm에 없는 버전이 있으면 `publish`, 둘 다 아니면 `none`.
  - `version`: "chore: version packages" PR을 열거나 갱신한다. 이 PR을 병합하는 것이 릴리스 승인이다.
  - `pack`: 빌드하고 `changeset pack`으로 tarball을 만든다. `id-token` 권한이 없다.
  - `publish`: `pack`이 만든 tarball만 올리고, 태그와 GitHub Release를 만든다. 이 잡만 `id-token: write`를 갖는다.
- 워크플로 기본 권한은 없고(`permissions: {}`), 잡마다 필요한 권한만 연다. 진행 중인 실행은 취소하지 않는다(`cancel-in-progress: false`). 일부 패키지만 올라간 상태를 만들지 않기 위해서다.
- 배포 경로에서는 mise 캐시를 쓰지 않고(`cache: false`), 설치 스크립트를 돌리지 않는다(`--ignore-scripts`). 체크아웃은 자격을 남기지 않는다(`persist-credentials: false`). 커밋·태그는 액션이 GitHub API로 만든다.
- 포크에서는 돌지 않는다(`github.repository` 조건).

### 2.2 인증

- 평소 배포는 **trusted publishing(OIDC)** 으로 한다. 등록할 값은 저장소 `jang2162/sillplate`, 워크플로 파일 `release.yml`, environment 없음, 허용 동작 `npm publish`다.
- **첫 배포만** 짧게 사는 granular access token을 GitHub 시크릿 `NPM_TOKEN`으로 넣어 같은 워크플로로 올린다. 배포 뒤 바로 토큰을 폐기하고 시크릿을 지운다.
  - 워크플로는 `NPM_TOKEN`이 있을 때만 `~/.npmrc`에 `${NODE_AUTH_TOKEN}` 자리표시를 쓴다. npm은 OIDC를 먼저 시도하고 안 되면 토큰을 쓴다.
  - 로컬 수동 배포 대신 이 방법을 고른 이유: 첫 버전부터 CI에서 빌드되고 provenance가 붙으며, 태그와 GitHub Release가 평소 릴리스와 같은 방식으로 만들어진다.
- provenance는 `NPM_CONFIG_PROVENANCE=true`로 두 경로 모두 켠다. trusted publishing은 저절로 붙이지만 토큰 배포는 붙이지 않기 때문이다.
- provenance와 trusted publishing은 `package.json`의 `repository.url`이 배포하는 GitHub 저장소와 정확히 맞아야 한다(대소문자 구분). 모든 패키지는 `git+https://github.com/jang2162/sillplate.git`과 `directory`를 갖는다.
- staged publishing(`npm stage publish` 후 사람이 2FA로 승인)은 쓰지 않는다. changesets의 staged publishing은 pnpm 11.3.0 이상을 요구하는데 저장소는 pnpm 10이다. Version PR 병합을 승인 단계로 삼는다.

### 2.3 실제 업로드 도구

- changesets는 pnpm 저장소에서 `pnpm publish <tarball>`을 부르고, pnpm 10은 tarball을 그대로 `npm publish`에 넘긴다. 따라서 OIDC 지원 여부는 **PATH의 npm 판**이 정한다. trusted publishing은 npm 11.5.1 이상, Node 22.14.0 이상이 필요하다.
- npm은 `mise.toml`이 고정한 Node에 딸린 판을 쓴다. Node를 바꿀 때 딸린 npm이 11.5.1 이상인지 확인한다(`npm --version`).

### 2.4 배포물

- tarball은 `pnpm pack`이 만든다. `workspace:` 범위를 실제 버전으로 바꾸고, 패키지에 `LICENSE`가 없으면 워크스페이스 루트의 `LICENSE`를 넣는다. 그래서 패키지별 `LICENSE`를 두지 않는다.
- 패키지마다 npm 화면에 보일 `README.md`를 둔다. 링크는 npm에서도 열리도록 GitHub 절대 주소로 쓴다.
- 메타데이터: `description`, `keywords`, `homepage`, `bugs`, `repository`(`directory` 포함), `engines.node >=24`(ADR-0001 런타임).
- 공개 `.d.ts`가 import하는 패키지가 자체 타입을 싣지 않으면, 그 `@types/*` 패키지를 `devDependencies`가 아니라 `dependencies`에 둔다(`@sillplate/db`의 `@types/pg`). devDependency면 소비자에게 설치되지 않아 `skipLibCheck: false`에서 TS7016이 난다. 다른 의존성이 같은 `@types/*`를 끌어와 npm이 최상위에 올려 주면 우연히 통과하므로, 확인은 그 패키지만 설치한 소비자로 한다.
- 소스 조건 `@sillplate/source`는 배포된 `exports`에 남는다. 그 대상 `./src/*.ts`는 tarball에 없다.
  - Node와 TypeScript는 소비자가 켠 조건만 본다. 소비자가 이 조건을 켜지 않으면 `types`와 `default`(`dist`)로 해석되어 문제가 없다.
  - 소비자가 `--conditions=@sillplate/source`나 `customConditions`에 이 이름을 넣으면 없는 파일로 해석되어 `ERR_MODULE_NOT_FOUND`가 난다. 이 조건은 이 저장소 안에서 빌드 없이 소스를 보려는 용도이므로 서비스 저장소에서 켜지 않는다.
  - `publishConfig.exports`로 배포본에서 조건을 걷어 내는 방법은 `exports`를 두 벌로 관리하게 해 갈라질 수 있으므로 쓰지 않는다.

### 2.5 사람이 하는 일

npm 조직 확보, 저장소 설정, 첫 배포, trusted publisher 등록 순서는 `CONTRIBUTING.md` 「릴리스」 절에 둔다.

## 3. 근거

- 장기 토큰을 두지 않으면 토큰 유출로 악성 버전이 올라가는 경로가 사라진다. 첫 배포 토큰도 하루짜리로 만들고 바로 폐기한다.
- 빌드(`pack`)와 업로드(`publish`)를 잡으로 나누면, 의존성 코드와 빌드 스크립트가 도는 잡에는 OIDC 토큰을 받을 권한이 없다.
- Version PR을 두면 무엇이 어떤 버전으로 나가는지 PR에서 검토하고 병합으로 승인한다.

## 4. 영향

- GitHub 저장소 설정 「Allow GitHub Actions to create and approve pull requests」를 켜야 Version PR이 열린다.
- `GITHUB_TOKEN`으로 연 Version PR에서는 CI(`ci.yml`)가 저절로 돌지 않는다. 사람이 PR을 닫았다 다시 열면 돈다.
- Version PR 커밋은 github-actions[bot] 이름의 `Signed-off-by`를 커밋 메시지에 담는다. DCO GitHub App은 작성자가 Bot인 커밋을 검사하지 않으므로(dcoapp/app `lib/dco.js`) 통과에 필요하지는 않고, 사람 커밋 기준과 맞추려 둔다.
- trusted publisher를 등록하지 않은 채 `NPM_TOKEN`도 없으면 `publish` 잡이 인증 오류로 실패한다. 아무것도 올라가지 않으므로, 등록한 뒤 실패한 잡을 다시 실행하면 된다(`pack` 산출물은 30일 보존).
- pnpm을 11로 올리면 `pnpm publish`가 npm을 거치지 않는다. 그때 OIDC와 provenance 동작을 다시 확인한다.
- Node를 올려 딸린 npm이 12 이상이 되면, changesets가 pnpm에 넘기는 `--no-git-checks`를 npm이 거부할 수 있다(npm 11.19는 경고만 낸다). 그때 배포 경로를 다시 확인한다.

## 5. 결정 기록

| # | 항목 | 결정 |
|---|---|---|
| 1 | 흐름 | changesets/action v2 하위 액션, Version PR 병합이 릴리스 승인 |
| 2 | 잡 분리 | `plan` → `version` 또는 `pack` → `publish`, `id-token`은 `publish`만 |
| 3 | 인증 | 평소 trusted publishing(OIDC), 첫 배포만 단기 granular token 후 폐기 |
| 4 | provenance | 두 경로 모두 `NPM_CONFIG_PROVENANCE=true` |
| 5 | 배포물 | `pnpm pack`, 루트 `LICENSE` 자동 포함, 패키지별 `README.md`, 소스 조건은 남김, 공개 `.d.ts`가 쓰는 `@types/*`는 `dependencies` |
| 6 | staged publishing | 쓰지 않음(pnpm 11.3.0 이상 필요) |
