# @sillplate/telemetry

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
