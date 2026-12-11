---
'@sillplate/db': patch
---

`createDb()`가 DB 연결이 서버 쪽에서 끊긴 오류를 받아 처리합니다. 전에는 쉬고 있던 연결이나 트랜잭션·`pool.connect()`로 빌려 간 연결이 끊기면(DB 재시작, `pg_terminate_backend`, 네트워크 끊김) 처리되지 않은 오류로 프로세스가 죽었습니다. 이제 실행 중이던 쿼리만 실패하고, 끊긴 연결은 버린 뒤 다음 쿼리에서 새로 연결합니다. 오류는 새 옵션 `createDb(cfg, { onError })`로 연결마다 많아야 한 번 넘기며(`pool.query()` 실행 중에 끊기면 오류가 호출자에게만 갑니다. pg-pool이 붙이는 `client` 속성은 뗍니다), 없으면 `console.error`에 오류 코드와 메시지를 씁니다.
