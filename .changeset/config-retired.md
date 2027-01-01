---
'@sillplate/config': patch
---

- `checkConfig`, `loadConfig`에 `retired`를 더했습니다. 새 이름 없이 없어진 변수(관리자 토큰 등)에 값이 남아 있으면 뜨되 경고합니다. 경고에는 이름과 대신 할 일만 쓰고 값은 쓰지 않습니다. `_FILE`도 함께 봅니다.
- **`PUBLIC_URL`이 `https`인데 `TRUST_PROXY`가 없으면 경고합니다.** 프록시 뒤의 모든 사람이 한 주소로 보여 시도 제한과 기록이 사람을 가르지 못합니다. 배포 전 검사(`config check --compose`)에도 나옵니다. 프록시의 주소나 대역을 적으면 사라집니다.
