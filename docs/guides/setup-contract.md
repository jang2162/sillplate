# 첫 설정 계약

직접 설치하는 서버가 첫 설정, 비밀번호 로그인, 계정 복구에서 지키는 약속입니다. `@sillplate/auth`가 이 계약을 지키고, 다른 언어로 쓴 서버도 같은 계약을 지킵니다. 왜 이렇게 정했는지는 [ADR-0011](../adr/0011-first-setup-and-sign-in.md)에, 2단계 인증과 패스키는 [ADR-0012](../adr/0012-second-factor-and-passkeys.md)에, 앱의 로그인은 [ADR-0014](../adr/0014-app-sign-in.md)에 있습니다.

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
- 글의 언어는 서비스가 고릅니다. 링크와 키의 꼴, 줄의 순서, 마지막 줄의 명령은 언어가 달라도 같습니다.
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
- `methods`는 로그인 화면에 그릴 수단입니다. `password`, 그리고 이 서버에 등록한 패스키가 있으면 `passkey`입니다.
- `secondFactors`는 이 서버에서 등록할 수 있는 2단계 인증입니다. `totp`, `passkey`입니다. 비어 있으면 「2단계 인증과 패스키」의 등록 주소가 없습니다.
- `singleAccount`가 `true`면 화면이 조직 이름과 사용자 이름을 묻지 않습니다.

### 첫 설정

| 요청 | 본문 | 성공 |
| --- | --- | --- |
| `POST /api/auth/setup/check` | `{ "key" }` | 200 `{ "expiresAt" }` |
| `POST /api/auth/setup` | `{ "key", "organizationName", "signInPolicy", "username", "password", "options" }` | 200 `{ "status": "signed_in", "user" }`와 세션 쿠키. `password_and_second_factor`를 골랐으면 `second_factor_setup_required` |

- `key` 대신 `previousToken`을 보낼 수 있습니다. 둘 가운데 하나만 보냅니다.
- `options`는 서비스가 더하는 답입니다. 없어도 됩니다. 빠진 답은 안전한 쪽(닫힌 쪽)으로 봅니다.
- `singleAccount` 서버는 `organizationName`과 `username`이 없어도 됩니다.
- `check`는 키를 쓰지 않습니다. 화면이 계정 칸을 보이기 전에 확인하는 데 씁니다.

### 로그인

| 요청 | 본문 | 성공 |
| --- | --- | --- |
| `POST /api/auth/sign-in` | `{ "login", "password" }` | 200 `{ "status": "signed_in", "user" }`와 세션 쿠키. 2단계 인증이 필요하면 세션 없이 다른 `status` |
| `POST /api/auth/sign-out` | 없음 | 204. 세션을 지우고 쿠키를 비운다 |
| `GET /api/auth/session` | | 200 `{ "user", "expiresAt" }` |
| `POST /api/auth/change-password` | `{ "currentPassword", "newPassword" }` | 204. 다른 세션이 모두 끊긴다. 앞 비밀번호로 시작해 아직 끝나지 않은 로그인도 남지 않는다 |

- `login`은 사용자 이름이나 이메일입니다. 이메일은 확인된 것과, 옮겨 온 계정이 로그인에 쓰던 것, 서비스가 계정을 만들며 넣은 것만 됩니다. `singleAccount` 서버는 `login`이 없어도 됩니다.
- **화면과 CLI는 `status`가 `signed_in`일 때만 로그인된 것으로 봅니다.** 200이어도 아직 로그인하지 않은 답이 있습니다(「2단계 인증과 패스키」).
- `user`는 `{ "id", "username", "name", "email", "role" }`입니다. 이메일이 없으면 `null`이고, `role`은 `admin`이나 `user`입니다.

### 계정 복구

| 요청 | 본문 | 성공 |
| --- | --- | --- |
| `POST /api/auth/recover/check` | `{ "key" }` | 200 `{ "username", "expiresAt", "resetsSecondFactor" }` |
| `POST /api/auth/recover` | `{ "key", "password" }` | 204. 그 사람의 세션이 모두 끊긴다. 끝나지 않은 로그인도 `change-password`와 같다. 로그인시키지 않는다 |

복구 링크는 `<PUBLIC_URL>/recover#<키>`입니다. `resetsSecondFactor`가 `true`면 비밀번호를 정할 때 인증 앱, 복구 코드, 패스키가 모두 지워집니다. 화면이 미리 알립니다. 2단계 인증이 없는 서버는 이 필드를 빼도 됩니다.

### 2단계 인증과 패스키

내놓지 않는 서버는 `secondFactors`를 비우고 이 절을 건너뜁니다.

**비밀번호가 맞아도 그것만으로 들어올 수 없는 계정이면 세션을 주지 않습니다.** 200과 함께 다음에 할 일을 답합니다.

| `status` | 뜻 | `methods` |
| --- | --- | --- |
| `second_factor_required` | 켜 둔 2단계 인증으로 이어 간다 | 낼 수 있는 것: `totp`, `recovery_code`, `passkey` |
| `second_factor_setup_required` | 필수인 서버인데 아직 없다. 등록하면 로그인된다 | 등록할 수 있는 것: `totp`, `passkey` |

누구인지는 15분짜리 쿠키로 잇습니다. `HttpOnly`, `SameSite=Strict`, `Path=/api/auth`입니다. 이 쿠키로는 아래의 둘째 단계와, 아직 아무것도 없는 계정의 등록만 됩니다.

| 요청 | 본문 | 성공 |
| --- | --- | --- |
| `POST /api/auth/sign-in/second-factor` | `{ "code" }` 또는 `{ "recoveryCode" }` | 200 `{ "status": "signed_in", "user" }`와 세션 쿠키. 2단계 인증을 켠 계정이면 남은 복구 코드의 수 `recoveryCodesLeft`도 |
| `POST /api/auth/passkeys/sign-in/options` | 없음 | 200 `{ "options", "state" }`. 누구에게나 같은 답이다 |
| `POST /api/auth/passkeys/sign-in` | `{ "state", "response" }` | 위와 같다. 비밀번호 없이도, 둘째 단계에서도 쓴다 |

**`recoveryCodesLeft`가 0이면 화면이 바로 `POST /api/auth/recovery-codes`를 불러 새 코드를 보입니다.** 마지막 코드를 썼거나, 패스키만 등록한 뒤에 서버가 2단계 인증을 필수로 바꾼 사람입니다. 기기를 잃으면 들어올 길이 없습니다.

로그인한 사람의 보안 설정입니다.

| 요청 | 본문 | 성공 |
| --- | --- | --- |
| `GET /api/auth/security` | | 200 `{ "required", "enabled", "confirmed", "addable", "totp", "recoveryCodesLeft", "passkeys" }`. `enabled`는 비밀번호만으로는 들어올 수 없는 계정인지다 |
| `POST /api/auth/confirm` | `{ "password" }`에, 2단계 인증을 켰으면 `code`나 `recoveryCode`. 또는 `{ "passkey": { "state", "response" } }` | 204. 10분 동안 아래를 할 수 있다 |
| `POST /api/auth/totp/setup` | 없음 | 200 `{ "secret", "uri", "state", "expiresAt" }`. 아직 켜지지 않았다 |
| `POST /api/auth/totp` | `{ "state", "code" }` | 200 `{ "status": "signed_in", "user", "recoveryCodes" }`. 있던 인증 앱은 바뀐다 |
| `POST /api/auth/totp/remove` | 없음 | 204 |
| `POST /api/auth/passkeys/options` | 없음 | 200 `{ "options", "state" }` |
| `POST /api/auth/passkeys` | `{ "state", "response", "name" }` | 200 `{ "status": "signed_in", "user", "recoveryCodes" }` |
| `POST /api/auth/passkeys/remove` | `{ "id" }` | 204 |
| `POST /api/auth/recovery-codes` | 없음 | 200 `{ "recoveryCodes" }`. 앞의 코드는 모두 못 쓴다 |

- **`recoveryCodes`는 2단계 인증이 켜질 때만 오고 다시 볼 수 없습니다.** 이미 켜져 있었거나 켜지지 않았으면 `null`입니다. 화면은 이것을 보이기 전에 다른 곳으로 넘어가지 않습니다.
- 수단을 빼도 다른 수단이 남아 있으면 2단계 인증은 켜진 채입니다. 마지막 수단을 뺄 때만 꺼집니다.
- `state`는 서버가 만든 글자입니다. 화면은 읽지 않고 그대로 돌려보냅니다. 인증 앱 등록은 30분, 패스키는 5분 동안 통합니다.
- `options`와 `response`는 WebAuthn의 JSON 꼴입니다. 바이트는 base64url입니다.
- 복구 코드는 키와 같은 글자 15개(75비트)를 5글자씩 `-`로 이은 것입니다. 받을 때 맞추는 법과 저장하는 법도 키와 같습니다.
- 인증 앱은 SHA-1, 6자리, 30초입니다. 앞뒤 한 칸까지 받고, 같은 코드는 한 번만 받습니다.
- 수단을 더하거나, 빼거나, 바꾸면 그 사람의 다른 세션이 끊깁니다. 이미 켜진 계정에 패스키를 더할 때만 끊지 않습니다.

### 앱의 로그인

패스키를 쓸 수 없는 앱(데스크톱 앱의 웹뷰)이 브라우저에서 확인받아 로그인합니다. 내놓지 않는 서버는 이 절을 건너뜁니다. 네 주소는 404입니다.

| 요청 | 부르는 쪽 | 본문 | 성공 |
| --- | --- | --- | --- |
| `POST /api/auth/app-sign-in/start` | 앱 | `{ "verifierHash" }` | 200 `{ "request", "tag", "expiresIn" }`. 아무것도 저장하지 않는다 |
| `POST /api/auth/app-sign-in/options` | 브라우저 | `{ "request" }` | 200 `{ "options", "state", "expiresIn" }`. 이 요청의 앞 승인은 이 순간 끝난다 |
| `POST /api/auth/app-sign-in/approve` | 브라우저 | `{ "request", "state", "response" }` | 200 `{ "code", "tag", "user", "expiresIn" }`. **쿠키를 주지 않는다** |
| `POST /api/auth/app-sign-in/finish` | 앱 | `{ "request", "verifier", "code" }` | 200 `{ "status": "signed_in", "user" }`와 세션 쿠키 |

- `verifier`는 앱이 만든 32바이트 난수의 base64url(43글자)입니다. `verifierHash`는 그 **글자**의 SHA-256을 base64url로 쓴 것입니다(RFC 7636의 `S256`). `verifier`는 `finish`에서 처음 보냅니다.
- `request`는 서버가 만든 글자입니다. 앱은 읽지 않고 브라우저로 넘깁니다. 화면의 주소는 `<PUBLIC_URL>/sign-in/app#<request>`입니다.
- `tag`는 요청의 해시 앞부분입니다. 앱으로 돌아가는 링크에 `code`와 함께 싣습니다. **앱은 지금 기다리는 요청의 것과 같을 때만 `finish`를 부르고, 아니면 아무것도 보내지 않습니다.**
- `code`는 숫자 여섯 자리입니다. 받을 때 공백과 `-`를 뗍니다.
- `expiresIn`은 남은 시간(초)입니다. 처음 요청한 때부터 5분이고 승인해도 늘지 않습니다.
- 서명은 이 요청을 위해 받은 것만 통합니다. **브라우저가 로그인돼 있어도 그것으로 승인하지 않습니다.**
- 요청 하나는 한 번만 로그인합니다. 숫자는 요청마다 다섯 번까지 틀릴 수 있고, 새로 승인해도 처음으로 돌아가지 않습니다. `verifier`가 틀리면 숫자를 견주지 않고 세지도 않습니다.
- 승인한 뒤에 비밀번호를 바꾸거나 그 패스키를 지우면 그 숫자는 통하지 않습니다.
- `verifier`, `request`, `code`를 로그, 트레이스, 감사 기록, DB에 남기지 않습니다. 숫자를 저장할 때는 서버의 비밀 키를 넣은 해시로 바꿉니다.

### 프로그램의 연결

CLI와 앱이 로그인한 브라우저의 승인을 받아 서비스의 토큰을 얻습니다. 내놓지 않는 서버는 이 절을 건너뜁니다. 다섯 주소는 404입니다.

| 요청 | 부르는 쪽 | 본문 | 성공 |
| --- | --- | --- | --- |
| `POST /api/auth/connect/start` | 프로그램 | `{ "verifierHash", "name", "data"?, "returnTo"? }` | 200 `{ "request", "url", "tag", "code"?, "expiresIn" }`. 아무것도 저장하지 않는다 |
| `POST /api/auth/connect/review` | 로그인한 브라우저 | `{ "request" }` | 200 `{ "status", "name", "code", "user", "details", "expiresIn" }` |
| `POST /api/auth/connect/approve` | 로그인한 브라우저 | `{ "request", "userId" }` | 200 `{ "code", "tag", "returnTo", "user", "expiresIn" }` |
| `POST /api/auth/connect/deny` | 로그인한 브라우저 | `{ "request" }` | 200 `{ "tag", "returnTo" }`. 낸 숫자도 끝난다 |
| `POST /api/auth/connect/finish` | 프로그램 | `{ "request", "verifier", "code" }` | 200 `{ "user", "result" }`. `result`는 서비스가 만든 것(토큰)이다. **쿠키를 주지 않는다** |

- `verifier`, `verifierHash`, `tag`는 「앱의 로그인」과 같습니다. 두 절의 요청과 숫자는 서로 통하지 않습니다.
- `url`은 `<PUBLIC_URL>/connect#<request>`입니다. 프로그램은 웹 주소인지 보고 엽니다. `url`이 `https`인데 프로그램이 `http`로 불렀으면 거기서 멈춥니다. 답에 토큰이 평문으로 옵니다.
- `name`은 이 기기의 이름입니다. 서버가 보이지 않는 글자를 걷고 40글자로 자릅니다. `data`는 서비스가 정한 것이고 JSON으로 1024글자까지입니다.
- `returnTo`는 `http://127.0.0.1:<포트>`나 `http://[::1]:<포트>`만 받습니다. 이름, 사용자 정보, 경로가 있으면 400입니다.
- `start`와 `review`의 `code`는 터미널과 화면에 함께 보여 견주는 여덟 글자(`K7QF-2M9T`)이고, `returnTo`가 있을 때만 옵니다. `approve`의 `code`는 숫자 여섯 자리입니다.
- `status`는 `waiting`, `approved`(이 세션이 숫자를 냄), `connected`(끝남), `denied`입니다. `expiresIn`은 승인할 수 있는 남은 초이고, `approved`면 숫자를 낼 수 있는 남은 초입니다. 화면은 남은 시간을 이것으로 다시 맞춥니다.
- `userId`는 화면에 보인 `user.id`입니다. 지금 로그인한 사람과 다르면 409 `account_changed`입니다. 화면을 다시 그려 누구인지 보입니다.
- **`returnTo`가 있으면 화면은 숫자를 보이지 않고, 그 주소로 폼(`POST`, `application/x-www-form-urlencoded`)을 보냅니다.** 승인은 `tag`와 `code`, 거부는 `tag`와 `denied=1`입니다. 숫자를 주소에 싣지 않습니다.
- 프로그램은 `tag`가 자기 요청의 것일 때만 `finish`를 부릅니다. 아니면 아무것도 보내지 않습니다.
- 승인까지 10분, 승인한 뒤 5분입니다. 요청 하나는 한 번만 쓰고, 숫자는 요청마다 다섯 번까지 틀릴 수 있습니다. 다시 승인해도 이어서 셉니다. `verifier`가 틀리면 숫자를 견주지 않고 세지도 않습니다.
- 승인한 세션이 끝나거나, 비밀번호가 바뀌거나, 계정이 막히면 그 숫자는 통하지 않습니다.
- `start`와 `finish`는 쿠키를 보지 않으므로 다른 출처의 앱에서도 받습니다. 믿는 프록시가 `http`로 왔다고 말한 것만 거절합니다. CORS 머리말은 앱이 있는 서비스가 답니다.
- `verifier`, `request`, 숫자를 로그, 트레이스, 감사 기록, DB에 남기지 않습니다.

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

- 첫 설정과 복구 화면은 `#` 뒤의 키를, 앱의 로그인과 프로그램의 연결 화면은 요청을 읽은 뒤 주소창에서 지웁니다(`history.replaceState`).
- 열려 있는 화면에 새 링크를 붙여 넣으면 `#` 뒤만 달라져 화면이 다시 열리지 않습니다. `hashchange`에서 새 키를 읽습니다.
- 키가 만료됐으면 새 키를 얻는 명령을 보입니다. 화면에서 새 키를 내지 않습니다.

- 프로그램의 연결 화면은 승인을 사람이 누른 때만 보내고, 화면에 보인 `user.id`를 함께 보냅니다. 숫자를 보낼 곳이 `http://127.0.0.1:<포트>`가 아니면 보내지 않습니다. 화면을 떠날 때 숫자를 지우고, 남은 시간은 `expiresIn`으로만 셉니다.

React로 그리는 화면은 `@sillplate/auth/react`가 이것을 모두 지킵니다. 서버의 언어와 상관없이 쓸 수 있습니다.

### 오류

| 상태 | `code` | `reason` | 경우 |
| --- | --- | --- | --- |
| 400 | `validation_failed` | | 빠진 필드, 사용자 이름이나 비밀번호의 규칙 |
| 401 | `unauthenticated` | `setup_key_invalid`, `setup_key_expired` | 틀린 키, 맞지만 24시간이 지난 키 |
| 401 | `unauthenticated` | `recovery_key_invalid` | 틀렸거나, 이미 썼거나, 24시간이 지난 키 |
| 401 | `unauthenticated` | `invalid_credentials` | 틀린 비밀번호, 없는 계정, 로그인에 쓸 수 없는 이메일. 셋을 구별하지 않는다 |
| 401 | `unauthenticated` | `second_factor_invalid` | 틀렸거나 이미 쓴 코드, 복구 코드 |
| 401 | `unauthenticated` | `sign_in_expired` | 비밀번호를 맞힌 지 15분이 지났거나 그사이 비밀번호가 바뀌었다. 비밀번호부터 다시 |
| 401 | `unauthenticated` | `passkey_invalid` | 등록하지 않은 패스키, 확인되지 않는 서명, 두 번째로 보낸 서명 |
| 401 | `unauthenticated` | `setup_expired` | `state`의 기한이 지났다. 등록을 처음부터 다시 |
| 401 | `unauthenticated` | `app_sign_in_expired` | 앱의 로그인 요청이 5분을 넘었거나, 이미 썼거나, 이 서버의 것이 아니거나, `verifier`가 다르다. 앱에서 처음부터 다시 |
| 401 | `unauthenticated` | `app_code_invalid` | 틀린 숫자. 아직 승인되지 않은 요청도 같다 |
| 401 | `unauthenticated` | `app_code_exhausted` | 숫자를 다섯 번 틀렸다. 앱에서 처음부터 다시 |
| 401 | `unauthenticated` | `connect_expired` | 프로그램의 연결이 기한을 넘었거나, 거부했거나, 이미 썼거나, 승인한 세션이 끝났거나, 이 서버의 것이 아니거나, `verifier`가 다르다. 프로그램에서 처음부터 다시 |
| 401 | `unauthenticated` | `connect_code_invalid` | 틀린 숫자. 아직 승인되지 않은 요청도 같다 |
| 401 | `unauthenticated` | `connect_code_exhausted` | 숫자를 다섯 번 틀렸다. 프로그램에서 처음부터 다시 |
| 401 | `unauthenticated` | | 로그인하지 않은 요청. 첫 설정 전의 모든 API |
| 403 | `permission_denied` | `confirmation_required` | 본인 확인을 한 지 10분이 지났다. `POST /api/auth/confirm` 뒤에 다시 |
| 403 | `permission_denied` | `account_blocked` | 서비스가 막은 계정. 비밀번호, 패스키, 복구 키가 **맞은 뒤에만** 온다. `userMessage`를 그대로 보인다 |
| 403 | `permission_denied` | `https_required` | `PUBLIC_URL`이 `https`인데 `http`로 온 요청 |
| 403 | `permission_denied` | `cross_origin` | 다른 화면이 시킨 요청 |
| 404 | `not_found` | | `cloud`의 첫 설정 |
| 409 | `conflict` | `setup_completed` | 이미 끝난 첫 설정 |
| 409 | `conflict` | `account_changed` | 연결을 승인하는 화면에 보인 사람이 아닌 계정으로 로그인돼 있다 |
| 409 | `conflict` | `last_second_factor` | 2단계 인증이 필수인 서버에서 마지막 수단을 빼려 했다 |
| 409 | `conflict` | `passkey_taken` | 이미 등록한 패스키 |
| 409 | `conflict` | `second_factor_off` | 2단계 인증을 켜지 않은 계정의 복구 코드 발급 |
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
| 인증 앱의 코드와 복구 코드: 주소와 계정마다, 전에 로그인한 브라우저마다 | 10 |
| 인증 앱의 코드와 복구 코드: 처음 보는 브라우저를 모두 합쳐 계정마다 | **24시간**에 30 |
| 앱의 로그인과 프로그램의 연결에 넣는 숫자: 요청마다 | 5. 기간이 아니라 그 요청이 끝날 때까지 |

- **맞는 키는 한도를 넘은 뒤에도 통합니다.** 틀린 키에만 429로 답합니다. 키는 100비트라 횟수를 막지 않아도 맞힐 수 없고, 맞는 키까지 막으면 바깥 사람이 첫 설정과 복구를 막을 수 있습니다. 복구 코드도 그렇습니다. 사람이 정한 값일 수 있는 `previousToken`과 6자리인 인증 앱의 코드는 한도를 넘으면 견주지 않고 거절합니다.
- **남이 틀려서 주인이 막히면 안 됩니다.** 로그인에 성공한 브라우저에 누구의 것인지 알리는, 서버만 만들 수 있는 쿠키(서명한 값이나, 서버가 해시로 기억하는 난수)를 주고, 그 쿠키가 있는 로그인은 그 브라우저의 횟수로만 셉니다. 복구로 비밀번호를 정한 브라우저에도 줍니다. 이 쿠키는 로그인을 대신하지 않습니다.
- 사설 주소는 「주소마다」로 세지 않습니다. 프록시를 믿도록 설정하지 않은 서버에서는 모든 사람이 프록시의 사설 주소 하나로 보입니다.
- IPv6는 앞 64비트를 한 주소로 봅니다.
- 견주기 전에 자리를 먼저 잡습니다. 나중에 세면 동시에 보낸 요청이 모두 통과합니다.

### 요청이 온 곳

- 상태를 바꾸는 요청은 `Sec-Fetch-Site`가 `same-origin`이나 `none`이 아니면 거절합니다. 이 머리말이 없으면 `Origin`의 호스트를 `Host`, `X-Forwarded-Host`, 공개 주소의 호스트와 견줍니다. 둘 다 없으면 브라우저가 아니므로 받습니다.
- 공개 주소가 `https`면 첫 설정, 로그인, 비밀번호 변경, 복구, 2단계 인증과 패스키는 `https`로 온 것만 받습니다. `Origin`이 있으면 그 스킴으로 봅니다. 없으면 TLS 연결이거나, 믿도록 설정한 프록시가 보낸 `X-Forwarded-Proto`의 마지막 값이 `https`여야 합니다. 믿지 않는 상대가 보낸 `X-Forwarded-Proto`는 읽지 않습니다.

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
| `<서비스> admin reset-link <사용자 이름> [--reset-2fa]` | 복구 링크를 출력한다. 앞에 낸 링크는 무효가 된다. `--reset-2fa`면 그 링크를 **쓸 때** 인증 앱, 복구 코드, 패스키를 모두 지운다 |
| `<서비스> admin sign-in-policy [password\|password-and-second-factor]` | 로그인 방식을 보이거나 바꾼다. 필수인 서버에서는 아직 등록하지 않은 계정과 복구 코드가 없는 계정의 이름도 보인다. `secondFactors`가 빈 서버에는 없어도 된다 |
| `<서비스> secrets renew` | 인증 앱의 비밀값을 `SECRET_ENCRYPTION_KEYS`의 첫 키로 다시 암호화한다. 옛 키가 필요한 것이 남으면 키마다 몇 개인지 보이고 실패한다. 아는 키가 하나뿐이면 그 이름을 말하고, 키를 더했으면 `docker compose up -d`로 다시 시작하라고 알리며 실패한다. `secondFactors`가 빈 서버에는 없어도 된다 |

**로그인 방식을 바꾸면 도는 서버가 다시 켜지 않아도 따릅니다.** 로그인에는 바로, 이미 있는 세션에는 10초 안에 적용됩니다. 서버가 여러 대여도 같습니다. 필수로 바꾸면 2단계 인증을 거치지 않은 세션을 받지 않습니다. 비밀번호로 바꿔도 이미 켠 계정은 계속 두 단계를 거칩니다.

계정이 하나뿐인 서버는 `setup key`와 사용자 이름 없는 `admin reset-link`만 있으면 됩니다.

## 확인하는 법

`@sillplate/testing/setup-contract`의 `checkSetupContract`가 떠 있는 서버를 밖에서 두드려 이 계약을 확인합니다. 서버의 주소, 로그를 읽는 함수, 명령을 실행하는 함수만 받으므로 서버의 언어를 가리지 않습니다. 2단계 인증은 `secondFactors`에 `totp`가 있을 때만 봅니다. 패스키와 그것을 쓰는 앱의 로그인은 브라우저와 기기가 있어야 하므로 보지 않습니다. 프로그램의 연결도 보지 않습니다. 받는 `data`가 서비스마다 다릅니다. **빈 서버에만 쓰세요.** 첫 설정을 마치고 관리자를 만듭니다.
