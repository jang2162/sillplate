import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

// 설정 키와 복구 키의 꼴은 docs/guides/setup-contract.md 「키」가 정본이다. 다른 언어의 서버도 같은 꼴을 쓴다.
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const NORMALIZED = /^[0-9A-HJKMNP-TV-Z]{20}$/

/** `text`는 표준 출력에만 쓰고 저장하지 않는다. */
export type Key = { text: string; hash: Buffer }

const sha256 = (value: string) => createHash('sha256').update(value).digest()

export function createKey(): Key {
  // 글자가 32개라 바이트의 아래 5비트를 그대로 써도 치우치지 않는다.
  const letters = Array.from(randomBytes(20), (byte) => ALPHABET[byte & 31]).join('')
  return { text: letters.replace(/.{5}(?=.)/g, '$&-'), hash: sha256(letters) }
}

/** 사람이 친 키를 맞춰 해시로 바꾼다. 키의 꼴이 아니면 null. */
export function hashKey(input: string): Buffer | null {
  if (input.length > 100) return null
  const letters = input.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1')
  return NORMALIZED.test(letters) ? sha256(letters) : null
}

export function sameHash(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b)
}
