---
'@sillplate/http': minor
---

- `publicConfig`가 `Promise`를 돌려줄 수 있습니다. 첫 설정이 끝났는지처럼 DB를 읽는 값을 `/api/config`에 실을 때 씁니다. **`createCoreHandlers(...).config()`를 직접 부르던 코드는 `await`를 붙여야 합니다.** `registerCore`, `mountCore`만 쓰면 바꿀 것이 없습니다.
- `trustsProxy(TRUST_PROXY)`: 바로 앞의 상대가 믿는 프록시인지 가립니다. `X-Forwarded-Proto`를 믿을지 정할 때 씁니다.
- `@sillplate/http/hono`의 `coreHandler`: 다른 core 패키지가 예약 경로에 다는 핸들러의 표식입니다. 서비스의 라우트에는 쓰지 않습니다.
