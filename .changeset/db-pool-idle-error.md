---
'@sillplate/db': patch
---

`createDb()`가 풀의 유휴 연결 오류를 받아 처리합니다. 전에는 쉬고 있던 연결이 서버 쪽에서 끊기면(DB 재시작, `pg_terminate_backend`, 네트워크 끊김) 처리되지 않은 오류로 프로세스가 죽었습니다. 이제 끊긴 연결은 버리고 다음 쿼리에서 새로 연결하며, 오류는 새 옵션 `createDb(cfg, { onError })`로 넘깁니다(없으면 `console.error`에 오류 코드와 메시지를 씁니다).
