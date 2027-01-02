import type pg from 'pg'
import type { z } from 'zod'
import type { SessionUser } from './contract.ts'

/**
 * 공개 API가 쓰는 타입. `engine.ts`에 두지 않는다. 거기의 선언 파일은 Better Auth의 타입을 끌고 온다(`test/bundle.test.ts`).
 */

export type PasswordFormat = {
  hash(password: string): Promise<string>
  verify(hash: string, password: string): Promise<boolean>
}

export type Session = { id: string; expiresAt: Date; user: SessionUser }

/** `cookies`는 응답에 그대로 실을 `Set-Cookie` 값이다. */
export type WithCookies<T> = { value: T; cookies: string[] }

export type SecondFactorOptions = {
  /**
   * `SECRET_ENCRYPTION_KEYS`. 인증 앱의 비밀값을 암호화해 저장한다. `AUTH_SECRET`과 나누어 그것을 바꿔도 인증 앱이 그대로다.
   * 키를 바꿀 때는 새 키를 앞에 더하고, `secrets renew`가 성공한 뒤에 옛 키를 뺀다. 먼저 빼면 그 키로 저장한 인증 앱은 코드를 확인하지 못한다.
   */
  encryptionKeys: string
}

export type ConnectAsk<Data = unknown> = {
  user: SessionUser
  /** 프로그램이 적은 이름. 믿을 수 없는 글이다. 보이지 않는 글자를 걷고 40글자로 잘랐고, 비어 있을 수 있다. */
  name: string
  data: Data
}

export type ConnectOptions<D extends z.ZodType = z.ZodType> = {
  /**
   * 프로그램이 함께 보내는 것(권한, 프로젝트). **주소에 실리므로 짧게 둔다.** 흔한 값은 기본값으로 두어 보내지 않게 하고
   * (`z.object({ … }).prefault({})`), 하나뿐이면 객체로 감싸지 않는다. UUID는 16바이트로 줄여 싣는다. 비밀값을 받지 않는다. 없으면 아무것도 받지 않는다.
   */
  data?: D
  /** 승인하기 전에 본인 확인을 요구한다. 로그인하거나 확인한 지 10분이 안 됐으면 묻지 않는다. 기본은 묻지 않는다. */
  confirm?: boolean
  /**
   * 승인 화면에 보일 것(권한의 이름, 프로젝트의 이름)을 JSON으로 답한다. 이 사람이 승인할 수 없으면 `HttpProblem`을 던진다.
   * 화면을 그릴 때와 승인할 때 부른다.
   */
  review?(ask: ConnectAsk<z.output<D>>): unknown
  /**
   * 토큰을 만들어 저장하고, 프로그램이 받을 것을 JSON으로 답한다. 숫자를 쓴 것으로 적는 트랜잭션 안이다. 던지면 숫자를 다시 쓸 수 있다.
   * **조직으로 좁히지 않은 채 불린다.** 조직별 표에는 `enterTenantClient`로 좁힌 뒤 넣는다. 승인한 뒤 권한이 바뀌었을 수 있어 다시 본다.
   */
  issue(client: pg.ClientBase, ask: ConnectAsk<z.output<D>>): Promise<unknown>
}
