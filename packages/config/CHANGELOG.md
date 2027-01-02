# @sillplate/config

## 0.3.3

### Patch Changes

- 4be05aa: Do not warn about a missing `TRUST_PROXY` when the service sets its own default for it with `extendFragment`.

## 0.3.2

### Patch Changes

- 92f048a: - `checkConfig`, `loadConfig`에 `retired`를 더했습니다. 새 이름 없이 없어진 변수(관리자 토큰 등)에 값이 남아 있으면 뜨되 경고합니다. 경고에는 이름과 대신 할 일만 쓰고 값은 쓰지 않습니다. `_FILE`도 함께 봅니다.
  - **`PUBLIC_URL`이 `https`인데 `TRUST_PROXY`가 없으면 경고합니다.** 프록시 뒤의 모든 사람이 한 주소로 보여 시도 제한과 기록이 사람을 가르지 못합니다. 배포 전 검사(`config check --compose`)에도 나옵니다. 프록시의 주소나 대역을 적으면 사라집니다.

## 0.3.1

### Patch Changes

- a5a4aad: 설치한 패키지에 `CHANGELOG.md`가 들어 있습니다.

## 0.3.0

### Minor Changes

- 68bda9a: **`@sillplate/*` 다섯 패키지를 한 번에 올리세요.** 일부만 올리면 `@sillplate/config`가 두 벌 설치되어 시크릿 가림이 조용히 빠질 수 있습니다. 올린 뒤 `pnpm why @sillplate/config`로 한 벌인지 확인하세요.
  
  **깨지는 변경:** `TRUST_PROXY`의 목록을 합쳐서 모든 주소가 되면(`0.0.0.0/1,128.0.0.0/1`) 시작하지 않습니다. 프록시의 주소나 대역만 적으세요. 배포 전에 `<서비스> config check`로 확인하세요.
  
  - `checkConfig`·`loadConfig`에 `renamed`(이름이 바뀐 변수 거절), `ignore`(경고하지 않을 이름), `selfhostOnly`(`cloud` 거절), `skip`(읽을 수 없는 변수)을 더했습니다.
  - `ConfigIssue`에 `code`가 생겼습니다: `required`, `invalid`, `file_conflict`, `file_unreadable`, `renamed`, `cloud_unsupported`. 문구를 다른 언어로 보이려면 `code`와 `key`로 고르세요. 오류 객체를 통째로 견주는 시험은 `code`를 더해야 합니다.
  - `env(…, { rule })`: 값이 틀렸을 때 그대로 보일 고정된 글입니다. 시크릿에도 보입니다.
  - `composeEnvironment`: `docker compose config --format json`에서 서비스 하나의 환경 변수를 꺼냅니다. 배포 전 검사에 씁니다.
  - `coreBase`, `encryptionConfig`에 값의 타입이 살아 있고 `CoreBaseValues`, `EncryptionValues`를 내보냅니다. `extendFragment`는 받은 조각의 타입을 그대로 돌려줍니다.
  - `NODE_VERSION`처럼 `NODE_`로 시작하는 변수를 오타로 알리지 않습니다.

## 0.2.0

### Minor Changes

- 0deef32: 이미 배포한 서비스가 core 설정으로 옮길 때 쓰는 것을 더하고, `TRUST_PROXY`를 시작할 때 검증합니다.
  
  **깨지는 변경:** `TRUST_PROXY`가 IP, 대역(`10.0.0.0/8`, `10.0.0.0/255.0.0.0`), `loopback`·`linklocal`·`uniquelocal`의 쉼표 목록이 아니면 시작하지 않습니다. `true`, 홉 수(`1`), 호스트 이름, 모든 주소를 믿는 `/0`을 거절합니다. Fastify의 `trustProxy`로 넘기던 앱에서는 이 가운데 숫자만 있는 값 말고는 원래도 서버를 만들 때 실패했습니다. 숫자만 있는 값은 홉 수가 아니라 IP로 읽혀 효과가 없었습니다. 프록시의 주소나 대역으로 바꾸세요.
  
  - `extendFragment(fragment, { 변수: { aliases, selfhostDefault } })`: core 변수에 서비스의 옛 이름과 셀프호스트 전용 기본값을 더합니다. `DEPLOYMENT_MODE=cloud`에서는 core의 규칙이 그대로입니다.
  - `DEFAULT_ORG_ID`, `DEFAULT_ORG_SLUG`: 조직 기능이 나오기 전까지 이미 있는 데이터가 속하는 기본 조직입니다. 모든 서비스가 같은 값을 씁니다.
  
  **0.1.0에서 올리기:** `^0.1.0`은 0.2.0을 받지 않으므로 `pnpm up --latest "@sillplate/*"`로 모든 패키지를 함께 올리세요. `TRUST_PROXY`를 쓰면 배포 전에 `<서비스> config check`로 값을 확인하세요. `.env.example`과 설정 문서를 다시 만드세요.

## 0.1.0

### Minor Changes

- dc953b4: 첫 릴리스. zod 설정 스키마, `loadConfig`, 시크릿 `_FILE` 처리, 설정 검사(`checkConfig`), `.env.example`·문서 생성, 암호화 키링과 SecretBox를 제공합니다.
