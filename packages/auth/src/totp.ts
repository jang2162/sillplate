import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

// 인증 앱이 모두 읽는 값이다: SHA-1, 6자리, 30초(ADR-0007 「2차 인증과 패스키」). 바꾸면 등록된 앱의 코드가 모두 틀린 것이 된다.
const STEP_MS = 30_000
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

/** RFC 4226이 권하는 160비트. */
export const createTotpSecret = (): Buffer => randomBytes(20)

export function base32(bytes: Uint8Array): string {
  const bits = Array.from(bytes, (byte) => byte.toString(2).padStart(8, '0')).join('')
  return (bits.match(/.{1,5}/g) ?? []).map((five) => BASE32[Number.parseInt(five.padEnd(5, '0'), 2)]).join('')
}

/** `step`은 1970년부터 센 30초의 번호다. */
export function totpCode(secret: Uint8Array, step: number): string {
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(step))
  const mac = createHmac('sha1', secret).update(counter).digest()
  const number = mac.readUInt32BE(mac[19]! & 15) & 0x7fffffff
  return String(number % 1_000_000).padStart(6, '0')
}

/**
 * 맞으면 그 코드의 30초 번호, 아니면 null. 시계가 어긋난 휴대폰을 위해 앞뒤 하나까지 본다.
 * 부르는 쪽이 번호를 저장해 같은 코드를 두 번 받지 않는다(RFC 6238 5.2절).
 */
export function verifyTotp(secret: Uint8Array, input: string, now: number = Date.now()): number | null {
  const code = input.replace(/\s/g, '')
  if (!/^[0-9]{6}$/.test(code)) return null
  const given = Buffer.from(code)
  const current = Math.floor(now / STEP_MS)
  let matched: number | null = null
  for (const step of [current - 1, current, current + 1]) {
    if (step >= 0 && timingSafeEqual(given, Buffer.from(totpCode(secret, step)))) matched = step
  }
  return matched
}

/** QR 코드에 담는 주소. 앱의 목록에 `issuer`와 `account`가 보인다. */
export function otpauthUri(secret: Uint8Array, { issuer, account }: { issuer: string; account: string }): string {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`
  return `otpauth://totp/${label}?secret=${base32(secret)}&issuer=${encodeURIComponent(issuer)}`
}
