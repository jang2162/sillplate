import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

// 설정 키와 복구 키의 꼴은 docs/guides/setup-contract.md 「키」가 정본이다. 다른 언어의 서버도 같은 꼴을 쓴다.
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
/** 20글자는 100비트, 15글자는 75비트다. 해시만 가진 사람이 모두 해 볼 수 없다. */
const KEY_LENGTH = 20
const RECOVERY_CODE_LENGTH = 15

/** `text`는 한 번만 보이고 저장하지 않는다. */
export type Key = { text: string; hash: Buffer }

const sha256 = (value: string) => createHash('sha256').update(value).digest()

function create(length: number): Key {
  // 글자가 32개라 바이트의 아래 5비트를 그대로 써도 치우치지 않는다.
  const letters = Array.from(randomBytes(length), (byte) => ALPHABET[byte & 31]).join('')
  return { text: letters.replace(/.{5}(?=.)/g, '$&-'), hash: sha256(letters) }
}

/** 사람이 친 것을 맞춰 해시로 바꾼다. 꼴이 아니면 null. */
function hash(input: string, length: number): Buffer | null {
  if (input.length > 100) return null
  const letters = input.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1')
  return letters.length === length && /^[0-9A-HJKMNP-TV-Z]+$/.test(letters) ? sha256(letters) : null
}

export const createKey = (): Key => create(KEY_LENGTH)
export const hashKey = (input: string): Buffer | null => hash(input, KEY_LENGTH)

/** 2단계 인증 기기를 잃었을 때 쓰는 코드. 사람이 열 개를 적어 두므로 키보다 짧다. */
export const createRecoveryCode = (): Key => create(RECOVERY_CODE_LENGTH)
export const hashRecoveryCode = (input: string): Buffer | null => hash(input, RECOVERY_CODE_LENGTH)

/** 사람이 두 화면을 눈으로 견주는 여덟 글자(40비트). 비밀값이 아니다. */
export const shortCode = (hash: Uint8Array): string =>
  Array.from(hash.subarray(0, 8), (byte) => ALPHABET[byte & 31])
    .join('')
    .replace(/^.{4}/, '$&-')

export function sameHash(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b)
}
