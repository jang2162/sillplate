import { describe, expect, it } from 'vitest'
import { base32, createTotpSecret, otpauthUri, totpCode, verifyTotp } from '../src/totp.ts'

// RFC 6238 부록 B의 SHA-1 시험값. 거기의 8자리에서 뒤의 6자리가 6자리 코드다.
const RFC_SECRET = Buffer.from('12345678901234567890')
const VECTORS: [seconds: number, code: string][] = [
  [59, '287082'],
  [1111111109, '081804'],
  [1111111111, '050471'],
  [1234567890, '005924'],
  [2000000000, '279037'],
  [20000000000, '353130'],
]

describe('totp', () => {
  it.each(VECTORS)('matches RFC 6238 at %i seconds', (seconds, code) => {
    expect(totpCode(RFC_SECRET, Math.floor(seconds / 30))).toBe(code)
  })

  it('accepts one step before and after, and says which step matched', () => {
    const now = 1_234_567_890_000
    const step = Math.floor(now / 30_000)
    for (const near of [-1, 0, 1]) expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, step + near), now)).toBe(step + near)
    for (const far of [-2, 2]) expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, step + far), now)).toBeNull()
  })

  it('reads a code with the spaces an app shows, and nothing else', () => {
    const now = 59_000
    expect(verifyTotp(RFC_SECRET, '287 082', now)).toBe(1)
    for (const wrong of ['', '28708', '2870820', '287082a', '２８７０８２', '287083']) expect(verifyTotp(RFC_SECRET, wrong, now)).toBeNull()
  })

  it('makes 160-bit secrets and writes them as the apps read them', () => {
    const secret = createTotpSecret()
    expect(secret).toHaveLength(20)
    expect(createTotpSecret().equals(secret)).toBe(false)
    expect(base32(Buffer.from('foobar'))).toBe('MZXW6YTBOI')
    expect(base32(RFC_SECRET)).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ')
  })

  it('names the server and the account in the app', () => {
    const uri = new URL(otpauthUri(RFC_SECRET, { issuer: 'mintage stamp', account: 'mina@stamp.example.com' }))
    expect(uri.protocol).toBe('otpauth:')
    expect(uri.href).toContain('otpauth://totp/mintage%20stamp:mina%40stamp.example.com?')
    expect(Object.fromEntries(uri.searchParams)).toEqual({ secret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', issuer: 'mintage stamp' })
    expect(uri.href).not.toContain('+') // 일부 앱은 `+`를 띄어쓰기로 읽지 않는다.
  })
})
