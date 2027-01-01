import type { FieldError } from '@sillplate/http'
import { isCommonPassword } from './common-passwords.ts'
import { textsOf } from './texts.ts'
import type { Texts } from './texts.ts'

const USERNAME = /^[a-z0-9][a-z0-9_.-]{2,31}$/
const MAX_USERNAME = 32
export const MIN_PASSWORD = 12
export const MAX_PASSWORD = 128

export const normalizeUsername = (input: string) => input.trim().toLowerCase()

/** 규칙은 ADR-0007 「계정 식별자」. 이미 `normalizeUsername`을 거친 값을 받는다. */
export function usernameProblem(username: string, texts: Texts = textsOf()): FieldError | null {
  if (USERNAME.test(username)) return null
  return {
    path: 'username',
    code: 'invalid_format',
    message: 'Must be 3 to 32 characters: a-z, 0-9, "_", ".", "-", starting with a letter or a digit.',
    userMessage: texts.usernameFormat,
  }
}

/** 사용자 이름이 없던 계정에 이메일의 앞부분으로 만들어 준다. 겹치면 뒤에 숫자를 붙인다. */
export function deriveUsername(source: string, taken: ReadonlySet<string>): string {
  const local = (source.split('@')[0] ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, '-')
    .replace(/^[^a-z0-9]+|-+$/g, '')
  const base = (local.length >= 3 ? local : local ? `${local}-user` : 'user').slice(0, MAX_USERNAME)
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? '' : `-${n}`
    const candidate = base.slice(0, MAX_USERNAME - suffix.length) + suffix
    if (!taken.has(candidate)) return candidate
  }
}

/** 한 글자나 짧은 묶음의 되풀이, 또는 이어지는 글자(`123…`, `zyx…`). 목록에 다 적을 수 없는 꼴이다. */
function isTrivial(password: string): boolean {
  if (/^(.{1,4})\1+$/su.test(password)) return true
  const codes = [...password].map((c) => c.codePointAt(0)!)
  // 9 다음의 0은 자판에서 이어진다.
  const step = (from: number, to: number) => (from === 0x39 && to === 0x30 ? 1 : to - from)
  const first = step(codes[0]!, codes[1]!)
  return Math.abs(first) === 1 && codes.every((code, i) => i === 0 || step(codes[i - 1]!, code) === first)
}

/** 새로 정하는 비밀번호만 본다. 로그인할 때는 보지 않는다. 규칙은 ADR-0007 「비밀번호」. */
export function passwordProblem(password: string, names: readonly string[], texts: Texts = textsOf()): FieldError | null {
  const problem = (code: string, message: string, userMessage: string): FieldError => ({ path: 'password', code, message, userMessage })
  const normalized = password.normalize('NFC')
  const length = [...normalized].length
  if (length < MIN_PASSWORD)
    return problem('too_short', `Must be at least ${MIN_PASSWORD} characters.`, texts.passwordTooShort(MIN_PASSWORD))
  if (length > MAX_PASSWORD) return problem('too_long', `Must be at most ${MAX_PASSWORD} characters.`, texts.passwordTooLong(MAX_PASSWORD))
  const lower = normalized.toLowerCase()
  if (isCommonPassword(lower) || isTrivial(lower)) return problem('too_common', 'This password is too common.', texts.passwordTooCommon)
  if (names.some((name) => name && lower.includes(name.toLowerCase()))) {
    return problem('contains_name', 'Must not contain the username or the service name.', texts.passwordContainsName)
  }
  return null
}
