# @sillplate/config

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
