---
'@sillplate/http': patch
---

화면을 함께 내는 앱과 이미 자기 로그인이 있는 앱이 어댑터를 그대로 쓸 수 있고, 오류에 세부 코드와 현지어 문구를 실을 수 있습니다. 0.2.0에서 올릴 때 고칠 것은 없습니다.

- Fastify `registerCore(app, { notFoundHandler: false })`: 404 처리기를 달지 않습니다. 앱이 `setNotFoundHandler`를 직접 답니다. Hono는 전부터 나중에 부른 `app.notFound()`가 이깁니다.
- `registerCore(app, { allowReserved: ['/api/auth/*'] })`, `checkRoutes(app, { allowReserved: ['/api/auth/*'] })`: core를 들이기 전부터 쓰던 예약 경로를 검사에서 뺍니다. core가 지금 답하는 경로는 뺄 수 없고, 예약 경로가 아닌 항목은 오류입니다.
- `HttpProblem`과 `problems.*`가 `reason`, `params`, `userMessage`를 받아 오류 본문에 싣습니다. 예: `problems.notFound({ reason: 'note_not_found', params: { path } })`. `problems.conflict('…')`처럼 글자만 넘기는 방법도 그대로입니다.
