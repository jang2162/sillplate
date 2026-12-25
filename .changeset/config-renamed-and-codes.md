---
'@sillplate/config': minor
---

**`@sillplate/*` 다섯 패키지를 한 번에 올리세요.** 일부만 올리면 `@sillplate/config`가 두 벌 설치되어 시크릿 가림이 조용히 빠질 수 있습니다. 올린 뒤 `pnpm why @sillplate/config`로 한 벌인지 확인하세요.

**깨지는 변경:** `TRUST_PROXY`의 목록을 합쳐서 모든 주소가 되면(`0.0.0.0/1,128.0.0.0/1`) 시작하지 않습니다. 프록시의 주소나 대역만 적으세요. 배포 전에 `<서비스> config check`로 확인하세요.

- `checkConfig`·`loadConfig`에 `renamed`(이름이 바뀐 변수 거절), `ignore`(경고하지 않을 이름), `selfhostOnly`(`cloud` 거절), `skip`(읽을 수 없는 변수)을 더했습니다.
- `ConfigIssue`에 `code`가 생겼습니다: `required`, `invalid`, `file_conflict`, `file_unreadable`, `renamed`, `cloud_unsupported`. 문구를 다른 언어로 보이려면 `code`와 `key`로 고르세요. 오류 객체를 통째로 견주는 시험은 `code`를 더해야 합니다.
- `env(…, { rule })`: 값이 틀렸을 때 그대로 보일 고정된 글입니다. 시크릿에도 보입니다.
- `composeEnvironment`: `docker compose config --format json`에서 서비스 하나의 환경 변수를 꺼냅니다. 배포 전 검사에 씁니다.
- `coreBase`, `encryptionConfig`에 값의 타입이 살아 있고 `CoreBaseValues`, `EncryptionValues`를 내보냅니다. `extendFragment`는 받은 조각의 타입을 그대로 돌려줍니다.
- `NODE_VERSION`처럼 `NODE_`로 시작하는 변수를 오타로 알리지 않습니다.
