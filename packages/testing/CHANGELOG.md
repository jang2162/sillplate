# @sillplate/testing

## 0.1.2

### Patch Changes

- 4f8b16f: `createTestAppLogin(url)`을 더했습니다. 슈퍼유저가 아닌 앱 로그인을 만들어, `withTenant`를 빠뜨린 조직 테이블 쿼리가 시험에서 권한 오류로 드러나게 합니다. `@sillplate/db` 0.2.0 이상의 core 마이그레이션을 적용한 DB에서 부릅니다.

## 0.1.1

### Patch Changes

- c8ba79c: `@types/pg`를 `devDependencies`에서 `dependencies`로 옮겼습니다. 공개 타입(`dist/postgres.d.ts`)이 `pg`를 import하므로, 전에는 `@sillplate/testing`만 설치한 소비자가 `skipLibCheck: false`에서 TS7016(`pg`의 선언 파일을 찾을 수 없음)을 받았습니다.
  
  `createTestPool`로 만든 풀의 연결이 서버 쪽에서 끊겨도(쉬는 중이든 빌려 간 중이든) 테스트 프로세스가 처리되지 않은 오류로 죽지 않고, 연결마다 많아야 한 줄을 `console.error`에 씁니다.

## 0.1.0

### Minor Changes

- dc953b4: 첫 릴리스. Testcontainers 기반 Postgres 시작과 테스트 DB 생성 도우미를 제공합니다.

### Patch Changes

- ca0b297: `createDb().close()`가 모든 DB 연결의 소켓이 닫힌 뒤에 끝납니다. 전에는 `pg` 풀의 `end()`처럼 소켓이 열린 채 끝나서, 닫은 직후 서버가 내려가면 연결이 서버의 종료 오류(`57P01`)를 받아 처리되지 않은 오류가 될 수 있었습니다. 서버가 응답하지 않아 소켓이 닫히지 않으면 2초 뒤 남은 소켓을 끊고 끝나므로, 종료가 멈추지 않습니다.
  
  `@sillplate/testing`에 같은 보장을 하는 `createTestPool`(콜백 형태 `end(cb)` 포함)과, 서버가 응답하지 않는 상황을 흉내 내는 TCP 프록시 `startStallingProxy`를 추가했습니다.
