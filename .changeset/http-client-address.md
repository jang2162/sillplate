---
'@sillplate/http': patch
---

- `clientAddress(TRUST_PROXY)`와 `@sillplate/http/hono`의 `clientIp(c, addressOf)`: Fastify가 아닌 곳(Hono, 소켓)에서 `TRUST_PROXY`로 클라이언트 IP를 구합니다. Fastify의 `request.ip`와 같은 라이브러리로 판정하고, 헤더의 값이 IP가 아니면 소켓 주소를 돌려줍니다. 의존성에 `@fastify/proxy-addr`가 늘었습니다.
- `HttpProblem`과 `problems.*`에 `headers`를 더했습니다. `Retry-After`를 오류에 실어 보냅니다.
- `errors[]`의 항목에 `userMessage`(사람에게 보일 현지어)를 더했습니다. Zod 오류를 옮길 때는 채우지 않습니다.
- `registerCore`, `mountCore`에 `mapError`를 더했습니다. `HttpProblem`이 아닌 오류를 옮깁니다. 주지 않으면 지금과 같습니다.
