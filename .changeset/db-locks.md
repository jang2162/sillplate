---
'@sillplate/db': patch
---

새 서브패스 `@sillplate/db/lock`을 더했습니다.

- `lockDirectory(dir, { waitMs, file })`: 폴더 하나를 한 프로세스만 쓰게 합니다. 프로세스가 죽으면 풀립니다. 이미 잠금을 쓰던 앱은 쓰던 파일 이름을 `file`로 주세요.
- `acquireServerLock(pool, { key, waitMs, onLost, onRegained, onTaken })`: DB 하나에 서버를 하나만 돌게 합니다. 연결이 끊기면 다시 잡습니다. 이미 advisory lock을 쓰던 앱은 쓰던 값을 `key`로 주면 옛 버전과 서로를 알아봅니다.
