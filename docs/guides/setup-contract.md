# 첫 설정 계약

직접 설치하는 서버가 첫 설정, 비밀번호 로그인, 계정 복구에서 지키는 약속입니다. `@sillplate/auth`가 이 계약을 지키고, 다른 언어로 쓴 서버도 같은 계약을 지킵니다. 왜 이렇게 정했는지는 [ADR-0011](../adr/0011-first-setup-and-sign-in.md)에 있습니다.

`<서비스>`는 서버의 실행 파일 이름입니다. 오류의 형식은 [ADR-0006](../adr/0006-api-and-errors.md) 「오류 형식」을 따릅니다.

## 키

설정 키와 복구 키는 꼴이 같습니다.

- 글자는 `0123456789ABCDEFGHJKMNPQRSTVWXYZ` 32개입니다. `I`, `L`, `O`, `U`가 없습니다.
- 암호용 난수로 20글자(100비트)를 뽑아 5글자씩 `-`로 잇습니다. 예: `7KQ2M-9TX4C-HB6RN-3WYPD`
- 받을 때는 대문자로 바꾸고, 공백과 `-`를 떼고, `O`는 `0`으로, `I`와 `L`은 `1`로 바꿉니다. 그 결과가 20글자가 아니면 틀린 키입니다.
- 맞춘 20글자의 SHA-256만 저장합니다. 견줄 때는 받은 것도 해시로 바꿔 상수 시간으로 견줍니다.
- 만든 때부터 24시간 동안 한 번 쓸 수 있습니다.

| 받은 것 | 맞춘 것 | SHA-256 |
| --- | --- | --- |
| `7KQ2M-9TX4C-HB6RN-3WYPD`, `7kq2m9tx4chb6rn3wypd` | `7KQ2M9TX4CHB6RN3WYPD` | `6740214ab06203e7608efd2beec2df4e28afb11bc6add195f81caa173f80f1d6` |
| `oIabc-defgh-jkmnp-qrstv`, `OLABC-DEFGH-JKMNP-QRSTV` | `01ABCDEFGHJKMNPQRSTV` | `de941e730a2d922dddbd6216bed346804e14c0a6d4d943938fc2954dbd645909` |

키의 원문은 표준 출력에만 나갑니다. 응답, 오류, 로거, 트레이스, 감사 기록에 싣지 않습니다.

## 서버가 뜰 때

첫 설정이 끝나지 않았으면 새 키를 만들고 아래 글을 표준 출력에 씁니다. 앞에 나온 키는 그 순간 무효가 됩니다. 로거를 거치지 않습니다.

```text
mintage-stamp의 초기 설정이 필요합니다.
24시간 안에 아래 링크를 여세요. 한 번만 사용할 수 있습니다.

  https://stamp.example.com/setup#7KQ2M-9TX4C-HB6RN-3WYPD

다른 주소로 접속하면 그 주소의 /setup에서 키를 입력하세요: 7KQ2M-9TX4C-HB6RN-3WYPD
새 키 발급: mintage-server setup key
```

- 링크는 `<PUBLIC_URL>/setup#<키>`입니다. 공개 주소를 모르는 서버는 링크 줄을 빼고 키 줄만 냅니다.
- 이미 쓰던 서버가 계정을 처음 만드는 경우에는 첫 줄만 다르게 쓸 수 있습니다.
- 첫 설정이 끝났거나 `cloud`면 아무것도 내지 않습니다.

## 주소와 응답

본문은 모두 JSON입니다. 비밀값을 담은 응답은 `Cache-Control: no-store`로 답합니다.

### `GET /api/config`

`publicUrl`에 공개 주소를, `auth`에 화면이 그릴 것을 싣습니다.

```json
{
  "publicUrl": "https://stamp.example.com",
  "auth": {
    "setup": { "required": true, "signInPolicies": ["password"], "previousToken": false },
    "methods": ["password"],
    "secondFactors": [],
    "singleAccount": false
  }
}
```

- `publicUrl`은 공개 주소입니다. 모르면 `null`입니다.
- `setup.required`가 `false`면 `setup`에 다른 필드가 없습니다. `cloud`에서는 `setup`이 `null`입니다.
- `signInPolicies`는 첫 설정에서 고를 수 있는 로그인 방식입니다. `password`, 또는 `password_and_second_factor`입니다. 화면은 이 목록에 있는 것만 보입니다.
- `previousToken`이 `true`면 키 대신 옛 관리자 토큰으로도 첫 설정을 할 수 있습니다.
- `singleAccount`가 `true`면 화면이 조직 이름과 사용자 이름을 묻지 않습니다.

### 첫 설정

| 요청 | 본문 | 성공 |
| --- | --- | --- |
| `POST /api/auth/setup/check` | `{ "key" }` | 200 `{ "expiresAt" }` |
| `POST /api/auth/setup` | `{ "key", "organizationName", "signInPolicy", "username", "password", "options" }` | 200 `{ "status": "signed_in", "user" }`와 세션 쿠키 |

- `key` 대신 `previousToken`을 보낼 수 있습니다. 둘 가운데 하나만 보냅니다.
- `options`는 서비스가 더하는 답입니다. 없어도 됩니다. 빠진 답은 안전한 쪽(닫힌 쪽)으로 봅니다.
- `singleAccount` 서버는 `organizationName`과 `username`이 없어도 됩니다.
- `check`는 키를 쓰지 않습니다. 화면이 계정 칸을 보이기 전에 확인하는 데 씁니다.

### 로그인

| 요청 | 본문 | 성공 |
| --- | --- | --- |
| `POST /api/auth/sign-in` | `{ "login", "password" }` | 200 `{ "status": "signed_in", "user" }`와 세션 쿠키 |
| `POST /api/auth/sign-out` | 없음 | 204. 세션을 지우고 쿠키를 비운다 |
| `GET /api/auth/session` | | 200 `{ "user", "expiresAt" }` |
| `POST /api/auth/change-password` | `{ "currentPassword", "newPassword" }` | 204. 다른 세션이 모두 끊긴다 |

- `login`은 사용자 이름이나 이메일입니다. 이메일은 확인된 것과, 옮겨 온 계정이 로그인에 쓰던 것만 됩니다. `singleAccount` 서버는 `login`이 없어도 됩니다.
- **화면은 `status`가 `signed_in`일 때만 로그인된 것으로 봅니다.** 2차 인증이 나오면 다른 값이 생깁니다.
- `user`는 `{ "id", "username", "name", "email", "role" }`입니다. 이메일이 없으면 `null`이고, `role`은 `admin`이나 `user`입니다.

### 계정 복구

| 요청 | 본문 | 성공 |
| --- | --- | --- |
| `POST /api/auth/recover/check` | `{ "key" }` | 200 `{ "username", "expiresAt" }` |
| `POST /api/auth/recover` | `{ "key", "password" }` | 204. 그 사람의 세션이 모두 끊긴다. 로그인시키지 않는다 |

복구 링크는 `<PUBLIC_URL>/recover#<키>`입니다.

### 화면이 지킬 것

- **비밀값 칸을 그리기 전에 주소를 봅니다.** `publicUrl`이 `https`인데 화면이 `http`로 열렸으면 그 주소의 같은 화면으로 옮깁니다. 서버도 `http`로 온 비밀값을 거절하지만, 그때는 이미 평문으로 지나간 뒤입니다. 키는 `#` 뒤에 있으므로 함께 옮깁니다.

  ```js
  const { publicUrl } = await (await fetch('/api/config')).json()
  if (location.protocol === 'http:' && publicUrl?.startsWith('https:')) {
    const target = new URL(publicUrl)
    target.pathname = location.pathname // 이어 붙여 풀면 `//evil.example/…` 같은 경로가 다른 사이트의 주소가 된다
    target.search = location.search
    target.hash = location.hash
    location.replace(target)
  }
  ```

- 첫 설정과 복구 화면은 `#` 뒤의 키를 읽은 뒤 주소창에서 지웁니다(`history.replaceState`).
- 열려 있는 화면에 새 링크를 붙여 넣으면 `#` 뒤만 달라져 화면이 다시 열리지 않습니다. `hashchange`에서 새 키를 읽습니다.
- 키가 만료됐으면 새 키를 얻는 명령을 보입니다. 화면에서 새 키를 내지 않습니다.

React로 그리는 화면은 `@sillplate/auth/react`가 이 셋을 지킵니다. 서버의 언어와 상관없이 쓸 수 있습니다.

### 오류

| 상태 | `code` | `reason` | 경우 |
| --- | --- | --- | --- |
| 400 | `validation_failed` | | 빠진 필드, 사용자 이름이나 비밀번호의 규칙 |
| 401 | `unauthenticated` | `setup_key_invalid`, `setup_key_expired` | 틀린 키, 맞지만 24시간이 지난 키 |
| 401 | `unauthenticated` | `recovery_key_invalid` | 틀렸거나, 이미 썼거나, 24시간이 지난 키 |
| 401 | `unauthenticated` | `invalid_credentials` | 틀린 비밀번호, 없는 계정, 로그인에 쓸 수 없는 이메일. 셋을 구별하지 않는다 |
| 401 | `unauthenticated` | | 로그인하지 않은 요청. 첫 설정 전의 모든 API |
| 403 | `permission_denied` | `https_required` | `PUBLIC_URL`이 `https`인데 `http`로 온 요청 |
| 403 | `permission_denied` | `cross_origin` | 다른 화면이 시킨 요청 |
| 404 | `not_found` | | `cloud`의 첫 설정 |
| 409 | `conflict` | `setup_completed` | 이미 끝난 첫 설정 |
| 429 | `rate_limited` | `too_many_attempts` | 시도 제한. `Retry-After`에 초를 싣는다. 맞는 키에는 이 답이 오지 않는다 |

첫 설정이 끝났으면 어떤 키든 409입니다. 끝나지 않았으면 키를 먼저 보고, 키가 맞을 때만 다른 필드의 오류를 알립니다.

## 규칙

### 사용자 이름과 비밀번호

- 사용자 이름은 3~32글자입니다. 소문자 `a-z`, 숫자, `_`, `.`, `-`를 쓰고 첫 글자는 영문이나 숫자입니다. 받은 것을 소문자로 바꿔 저장합니다.
- 비밀번호는 12~128글자입니다(NFC로 맞춘 뒤의 유니코드 글자 수). 흔한 비밀번호와 사용자 이름이나 서비스 이름이 든 비밀번호는 받지 않습니다.
- 같은 글자를 완성형(NFC)으로 보내도 조합형(NFD)으로 보내도 같은 비밀번호입니다.
- 비밀번호의 규칙은 새로 정할 때만 봅니다. 로그인할 때는 보지 않습니다.

### 시도 제한

15분 동안의 틀린 시도를 셉니다. 맞은 시도는 세지 않습니다.

| 무엇 | 한도 |
| --- | --- |
| 설정 키, 복구 키, `previousToken`: 주소마다(셋을 합쳐) | 10 |
| 설정 키, 복구 키, `previousToken`: 서버 전체(셋을 합쳐) | 100 |
| 비밀번호: 주소와 계정마다 | 10 |
| 비밀번호: 주소마다 | 50 |
| 비밀번호: 전에 로그인한 브라우저마다 | 10. 위의 둘과 따로 센다 |

- **맞는 키는 한도를 넘은 뒤에도 통합니다.** 틀린 키에만 429로 답합니다. 키는 100비트라 횟수를 막지 않아도 맞힐 수 없고, 맞는 키까지 막으면 바깥 사람이 첫 설정과 복구를 막을 수 있습니다. 사람이 정한 값일 수 있는 `previousToken`은 한도를 넘으면 견주지 않고 거절합니다.
- **남이 틀려서 주인이 막히면 안 됩니다.** 로그인에 성공한 브라우저에 누구의 것인지 서명한 쿠키를 주고, 그 쿠키가 있는 로그인은 그 브라우저의 횟수로만 셉니다. 복구로 비밀번호를 정한 브라우저에도 줍니다. 이 쿠키는 로그인을 대신하지 않습니다.
- 사설 주소는 「주소마다」로 세지 않습니다. 프록시를 믿도록 설정하지 않은 서버에서는 모든 사람이 프록시의 사설 주소 하나로 보입니다.
- IPv6는 앞 64비트를 한 주소로 봅니다.
- 견주기 전에 자리를 먼저 잡습니다. 나중에 세면 동시에 보낸 요청이 모두 통과합니다.

### 요청이 온 곳

- 상태를 바꾸는 요청은 `Sec-Fetch-Site`가 `same-origin`이나 `none`이 아니면 거절합니다. 이 머리말이 없으면 `Origin`의 호스트를 `Host`, `X-Forwarded-Host`, 공개 주소의 호스트와 견줍니다. 둘 다 없으면 브라우저가 아니므로 받습니다.
- 공개 주소가 `https`면 첫 설정, 로그인, 비밀번호 변경, 복구는 `https`로 온 것만 받습니다. `Origin`이 있으면 그 스킴으로 봅니다. 없으면 TLS 연결이거나, 믿도록 설정한 프록시가 보낸 `X-Forwarded-Proto`의 마지막 값이 `https`여야 합니다. 믿지 않는 상대가 보낸 `X-Forwarded-Proto`는 읽지 않습니다.

### 세션

- 쿠키로만 받습니다. `HttpOnly`, `SameSite=Lax`, `Path=/`이고 공개 주소가 `https`면 `Secure`입니다.
- DB나 파일에 저장된 값만으로는 로그인할 수 없습니다. 해시를 저장하거나, 서버의 비밀 키로 서명한 쿠키만 받습니다.
- `Authorization` 머리말로 받지 않습니다.

## 명령

| 명령 | 하는 일 |
| --- | --- |
| `<서비스> setup key` | 새 설정 키와 링크를 출력한다. 첫 설정이 끝났으면 실패한다 |
| `<서비스> admin create <사용자 이름> [조직 이름]` | 관리자를 만든다. 비밀번호는 터미널에서 묻고, 터미널이 아니면 표준 입력의 첫 줄에서 읽는다. 첫 설정 전이면 첫 설정이 끝난다. 조직 이름을 빼면 서비스 이름을 쓴다 |
| `<서비스> admin list` | 계정의 이름과 역할을 보인다. 관리자가 먼저다 |
| `<서비스> admin grant <사용자 이름>` | 있는 계정을 관리자로 한다 |
| `<서비스> admin reset-link <사용자 이름>` | 복구 링크를 출력한다. 앞에 낸 링크는 무효가 된다 |

계정이 하나뿐인 서버는 `setup key`와 사용자 이름 없는 `admin reset-link`만 있으면 됩니다.

## 확인하는 법

`@sillplate/testing/setup-contract`의 `checkSetupContract`가 떠 있는 서버를 밖에서 두드려 이 계약을 확인합니다. 서버의 주소, 로그를 읽는 함수, 명령을 실행하는 함수만 받으므로 서버의 언어를 가리지 않습니다. **빈 서버에만 쓰세요.** 첫 설정을 마치고 관리자를 만듭니다.
