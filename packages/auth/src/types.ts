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
