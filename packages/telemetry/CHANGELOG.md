# @sillplate/telemetry

## 0.2.1

### Patch Changes

- dc60639: `createLogger`가 어떤 이름으로 실은 오류에서든 값을 뺍니다. 0.2.0은 `err`, `error`, `cause` 자리만 봐서, `{ recordError: err }`처럼 다른 이름으로 실으면 PostgreSQL의 `detail`이 로그에 남았습니다. 이제 보통 객체와 배열 안의 오류(다섯 단계까지), `child`와 `setBindings`로 묶은 값, `%o`에 끼워 넣은 객체도 봅니다. `errorValues: 'keep'`은 그대로입니다.
  
  오류를 `{ message, stack }`으로 먼저 풀어 넘기면 오류인지 알 수 없어 값을 빼지 못합니다. 풀지 말고 그대로 넘기고, 콘솔로 찍을 때는 `safeError`를 부르세요.
- a5a4aad: 설치한 패키지에 `CHANGELOG.md`가 들어 있습니다.
- Updated dependencies [a5a4aad]
  - @sillplate/config@0.3.1

## 0.2.0

### Minor Changes

- d1de2b8: **`@sillplate/config` 0.3.0이 필요합니다. `@sillplate/*` 다섯 패키지를 한 번에 올리세요.**
  
  **깨지는 변경:** `createLogger`가 `err`, `error`, `cause` 자리의 오류에서 값을 뺍니다. PostgreSQL의 `detail`과 `where`, 질의의 매개변수, 값이 섞이는 `message`(SQLSTATE 22·23 부류, Drizzle의 질의 오류, `JSON.parse`의 오류)가 로그에 남지 않습니다. 오류 클래스의 이름(`type`), `code`, 제약·테이블·열의 이름, `$1`이 든 SQL, 스택은 남습니다.
  
  - 할 일: 로그 수집 규칙이 `err.detail`이나 `err.message`를 보는지 확인하세요. 보고 있으면 `err.code`와 `err.constraint`로 바꾸세요.
  - 지금처럼 모두 남기려면 `createLogger({ …, errorValues: 'keep' })`를 주세요.
  - 오류에 앱이 붙인 속성도 이름과 번호(`code`, `status` 등) 말고는 남지 않습니다. 필요한 값은 오류 옆에 따로 실으세요(`log.error({ err, noteId })`).
  
  `@sillplate/telemetry/error`의 `safeError(err)`는 같은 규칙으로 오류를 바꿉니다. pino를 불러오지 않아 CLI의 출력에 쓸 수 있습니다.
  
  `telemetryConfig`에 값의 타입이 살아 있고 `TelemetryValues`를 내보냅니다.

### Patch Changes

- Updated dependencies [68bda9a]
  - @sillplate/config@0.3.0

## 0.1.1

### Patch Changes

- Updated dependencies [0deef32]
  - @sillplate/config@0.2.0

## 0.1.0

### Minor Changes

- dc953b4: 첫 릴리스. pino 로거, OpenTelemetry 시작(`startTelemetry`), 텔레메트리 설정 조각을 제공합니다.

### Patch Changes

- Updated dependencies [dc953b4]
  - @sillplate/config@0.1.0
