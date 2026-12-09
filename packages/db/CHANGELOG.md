# @sillplate/db

## 0.1.0

### Minor Changes

- dc953b4: 첫 릴리스. `core` 스키마 마이그레이션 실행기(잠금·체크섬·서비스 훅), DB 모드, `withTenant`/`withSystem`, `core.enable_tenant_rls()`, 준비 상태(`dbReadiness`)를 제공합니다.

### Patch Changes

- ca0b297: `createDb().close()`가 모든 DB 연결의 소켓이 닫힌 뒤에 끝납니다. 전에는 `pg` 풀의 `end()`처럼 소켓이 열린 채 끝나서, 닫은 직후 서버가 내려가면 연결이 서버의 종료 오류(`57P01`)를 받아 처리되지 않은 오류가 될 수 있었습니다. 서버가 응답하지 않아 소켓이 닫히지 않으면 2초 뒤 남은 소켓을 끊고 끝나므로, 종료가 멈추지 않습니다.
  
  `@sillplate/testing`에 같은 보장을 하는 `createTestPool`(콜백 형태 `end(cb)` 포함)과, 서버가 응답하지 않는 상황을 흉내 내는 TCP 프록시 `startStallingProxy`를 추가했습니다.
- Updated dependencies [dc953b4]
  - @sillplate/config@0.1.0
