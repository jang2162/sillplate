---
'@sillplate/db': patch
'@sillplate/testing': patch
---

`createDb().close()`가 모든 DB 연결의 소켓이 닫힌 뒤에 끝납니다. 전에는 `pg` 풀의 `end()`처럼 소켓이 열린 채 끝나서, 닫은 직후 서버가 내려가면 연결이 서버의 종료 오류(`57P01`)를 받아 처리되지 않은 오류가 될 수 있었습니다. `@sillplate/testing`에 같은 보장을 하는 `createTestPool`을 추가했습니다.
