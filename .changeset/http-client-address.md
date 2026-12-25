---
'@sillplate/http': patch
---

- `clientAddress(TRUST_PROXY)`와 `@sillplate/http/hono`의 `clientIp(c, addressOf)`: Fastify가 아닌 곳(Hono, 소켓)에서 `TRUST_PROXY`로 클라이언트 IP를 구한다. Fastify의 `request.ip`와 같은 라이브러리로 판정하고, 헤더의 값이 IP가 아니면 소켓 주소를 돌려준다. 의존성에 `@fastify/proxy-addr`가 는다.
- `HttpProblem`과 `problems.*`에 `headers`를 더했다. `Retry-After`를 오류에 실어 보낸다.
- `errors[]`의 항목에 `userMessage`(사람에게 보일 현지어)를 더했다. Zod 오류를 옮길 때는 채우지 않는다.
- `registerCore`, `mountCore`에 `mapError`를 더했다. `HttpProblem`이 아닌 오류를 옮긴다. 주지 않으면 지금과 같다.
