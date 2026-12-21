# @sillplate/db

## 0.1.2

### Patch Changes

- 12dca53: README의 `createDb` 연결 끊김 설명에서 긴 문장을 나눴습니다. 동작은 그대로입니다.

## 0.1.1

### Patch Changes

- 79ed134: `createDb()`가 DB 연결이 서버 쪽에서 끊긴 오류를 받아 처리합니다. 전에는 쉬고 있던 연결이나 트랜잭션·`pool.connect()`로 빌려 간 연결이 끊기면(DB 재시작, `pg_terminate_backend`, 네트워크 끊김) 처리되지 않은 오류로 프로세스가 죽었습니다. 이제 실행 중이던 쿼리만 실패하고, 끊긴 연결은 버린 뒤 다음 쿼리에서 새로 연결합니다. 오류는 새 옵션 `createDb(cfg, { onError })`로 연결마다 많아야 한 번 넘기며(`pool.query()` 실행 중에 끊기면 오류가 호출자에게만 갑니다. pg-pool이 붙이는 `client` 속성은 뗍니다), 없으면 `console.error`에 오류 코드와 메시지를 씁니다.

## 0.1.0

### Minor Changes

- dc953b4: 첫 릴리스. `core` 스키마 마이그레이션 실행기(잠금·체크섬·서비스 훅), DB 모드, `withTenant`/`withSystem`, `core.enable_tenant_rls()`, 준비 상태(`dbReadiness`)를 제공합니다.

### Patch Changes

- ca0b297: `createDb().close()`가 모든 DB 연결의 소켓이 닫힌 뒤에 끝납니다. 전에는 `pg` 풀의 `end()`처럼 소켓이 열린 채 끝나서, 닫은 직후 서버가 내려가면 연결이 서버의 종료 오류(`57P01`)를 받아 처리되지 않은 오류가 될 수 있었습니다. 서버가 응답하지 않아 소켓이 닫히지 않으면 2초 뒤 남은 소켓을 끊고 끝나므로, 종료가 멈추지 않습니다.
  
  `@sillplate/testing`에 같은 보장을 하는 `createTestPool`(콜백 형태 `end(cb)` 포함)과, 서버가 응답하지 않는 상황을 흉내 내는 TCP 프록시 `startStallingProxy`를 추가했습니다.
- Updated dependencies [dc953b4]
  - @sillplate/config@0.1.0
