---
'@sillplate/db': patch
---

- `acquireServerLock`에 `onWaiting`을 더했습니다. 앞 서버를 기다리기 시작할 때 한 번 부릅니다.
- `createDb<Tables>`, `createProbeDb<Tables>`, `DbHandle<Tables>`로 서비스의 테이블 타입을 받습니다. 주지 않으면 지금처럼 `Kysely<unknown>`입니다.
