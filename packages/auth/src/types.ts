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
