---
'@sillplate/db': patch
---

새 서브패스 `@sillplate/db/lock`.

- `lockDirectory(dir, { waitMs, file })`: 폴더 하나를 한 프로세스만 쓰게 한다. 프로세스가 죽으면 풀린다. 이미 잠금을 쓰던 앱은 쓰던 파일 이름을 `file`로 준다.
- `acquireServerLock(pool, { key, waitMs, onLost, onRegained, onTaken })`: DB 하나에 서버를 하나만 돌게 한다. 연결이 끊기면 다시 잡는다. 이미 advisory lock을 쓰던 앱은 쓰던 값을 `key`로 주면 옛 버전과 서로를 알아본다.
