# @sillplate/testing

## 0.1.6

### Patch Changes

- 694f801: Second factor and passkeys. Services that do not pass `secondFactor` keep working as before.
  
  - `createAuth({ secondFactor: { encryptionKeys } })` lets people add an authenticator app (with ten one-time recovery codes) and passkeys. `encryptionKeys` is `SECRET_ENCRYPTION_KEYS` from `encryptionConfig`, a new required variable for services that did not use that fragment. The first setup then offers `password_and_second_factor`, which requires it for everyone.
  - An account with a second factor never opens with the password alone: not at sign-in, after a recovery link or a password change, with an old cookie, or from a client that sends the password.
  - `admin reset-link <username> --reset-2fa` prints a link that also drops the second factor when it is used.
  - `admin sign-in-policy [password|password-and-second-factor]` shows or changes what the first setup chose. Running servers follow without a restart: new sign-ins at once, existing sessions within ten seconds. It names the accounts that have no second factor yet.
  - Somebody who signs in with no recovery codes left gets new ones (`recoveryCodesLeft: 0`, and the `recovery_codes` step of `useSignIn`).
  - `@sillplate/auth/react`: `useSignIn`, `useEnrollment`, `useConfirmation` and `useSecurity`.
  - A database error while checking the current password no longer counts as a wrong attempt.
  - `checkSetupContract` also checks the second factor of a server that offers it.
  
  **Breaking in `@sillplate/auth/react`:** `signIn` and `finishSetup` of the client now return the result of the sign-in (`{ status, … }`), not the user. Only `status: 'signed_in'` means that somebody signed in. Replace `useAuthRequest(client.signIn, …)` with `useSignIn`. `useSetup` still calls `onDone(user)`.
  
  Call `parseAuthCommand` before your own `parseArgs`, or strict parsing rejects `--reset-2fa`.
  
  Run `migrate`: this adds `0002_second_factor.sql`. If you roll back to 0.1, people who turned on a second factor cannot sign in until you upgrade again.

## 0.1.5

### Patch Changes

- 92f048a: 새 서브패스 `@sillplate/testing/setup-contract`의 `checkSetupContract`: 떠 있는 서버를 밖에서 두드려 「첫 설정 계약」(첫 설정, 로그인, 세션, 시도 제한, 복구)을 지키는지 봅니다. 주소, 로그, 명령만 받으므로 서버의 언어를 가리지 않습니다. 첫 설정을 하지 않은 빈 서버에만 쓰세요.

## 0.1.4

### Patch Changes

- a5a4aad: 설치한 패키지에 `CHANGELOG.md`가 들어 있습니다.

## 0.1.3

### Patch Changes

- 9d16d0d: - `findUnguardedOrgRoutes({ routes, request, fill, public })`: 조직 확인을 빠뜨린 라우트를 찾습니다. 라우트는 `recordRoutes(app)`(Fastify, 라우트를 등록하기 전에)나 `routesOf(app)`(Hono)로 모읍니다.
  - `findUnprotectedTables(pool, { withoutOrg, exempt })`: RLS, `FORCE`, 정책이 빠진 테이블과 `org_id`를 빠뜨린 테이블을 찾습니다.
  - `createTestDatabase(url, { template })`: 마이그레이션한 DB를 본떠 새 DB를 만듭니다.

## 0.1.2

### Patch Changes

- 4f8b16f: `createTestAppLogin(url)`을 더했습니다. 슈퍼유저가 아닌 앱 로그인을 만들어, `withTenant`를 빠뜨린 조직 테이블 쿼리가 시험에서 권한 오류로 드러나게 합니다. `@sillplate/db` 0.2.0 이상의 core 마이그레이션을 적용한 DB에서 부릅니다.

## 0.1.1

### Patch Changes

- c8ba79c: `@types/pg`를 `devDependencies`에서 `dependencies`로 옮겼습니다. 공개 타입(`dist/postgres.d.ts`)이 `pg`를 import하므로, 전에는 `@sillplate/testing`만 설치한 소비자가 `skipLibCheck: false`에서 TS7016(`pg`의 선언 파일을 찾을 수 없음)을 받았습니다.
  
  `createTestPool`로 만든 풀의 연결이 서버 쪽에서 끊겨도(쉬는 중이든 빌려 간 중이든) 테스트 프로세스가 처리되지 않은 오류로 죽지 않고, 연결마다 많아야 한 줄을 `console.error`에 씁니다.

## 0.1.0

### Minor Changes

- dc953b4: 첫 릴리스. Testcontainers 기반 Postgres 시작과 테스트 DB 생성 도우미를 제공합니다.

### Patch Changes

- ca0b297: `createDb().close()`가 모든 DB 연결의 소켓이 닫힌 뒤에 끝납니다. 전에는 `pg` 풀의 `end()`처럼 소켓이 열린 채 끝나서, 닫은 직후 서버가 내려가면 연결이 서버의 종료 오류(`57P01`)를 받아 처리되지 않은 오류가 될 수 있었습니다. 서버가 응답하지 않아 소켓이 닫히지 않으면 2초 뒤 남은 소켓을 끊고 끝나므로, 종료가 멈추지 않습니다.
  
  `@sillplate/testing`에 같은 보장을 하는 `createTestPool`(콜백 형태 `end(cb)` 포함)과, 서버가 응답하지 않는 상황을 흉내 내는 TCP 프록시 `startStallingProxy`를 추가했습니다.
