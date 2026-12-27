---
'@sillplate/telemetry': patch
---

`createLogger`가 어떤 이름으로 실은 오류에서든 값을 뺍니다. 0.2.0은 `err`, `error`, `cause` 자리만 봐서, `{ recordError: err }`처럼 다른 이름으로 실으면 PostgreSQL의 `detail`이 로그에 남았습니다. 이제 보통 객체와 배열 안의 오류(다섯 단계까지), `child`와 `setBindings`로 묶은 값, `%o`에 끼워 넣은 객체도 봅니다. `errorValues: 'keep'`은 그대로입니다.

오류를 `{ message, stack }`으로 먼저 풀어 넘기면 오류인지 알 수 없어 값을 빼지 못합니다. 풀지 말고 그대로 넘기고, 콘솔로 찍을 때는 `safeError`를 부르세요.
