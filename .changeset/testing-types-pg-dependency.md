---
'@sillplate/testing': patch
---

`@types/pg`를 `devDependencies`에서 `dependencies`로 옮겼습니다. 공개 타입(`dist/postgres.d.ts`)이 `pg`를 import하므로, 전에는 `@sillplate/testing`만 설치한 소비자가 `skipLibCheck: false`에서 TS7016(`pg`의 선언 파일을 찾을 수 없음)을 받았습니다.
