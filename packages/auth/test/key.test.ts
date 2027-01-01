import { describe, expect, it, vi } from 'vitest'

const compared = vi.hoisted(() => [] as [number, number][])
vi.mock('node:crypto', async (original) => {
  const crypto = await original<typeof import('node:crypto')>()
  return {
    ...crypto,
    timingSafeEqual: (a: NodeJS.ArrayBufferView, b: NodeJS.ArrayBufferView) => {
      compared.push([a.byteLength, b.byteLength])
      return crypto.timingSafeEqual(a, b)
    },
  }
})

const { createKey, createRecoveryCode, hashKey, hashRecoveryCode, sameHash } = await import('../src/key.ts')

// docs/guides/setup-contract.md 「키」의 표와 같은 값이다.
const vectors: [string[], string][] = [
  [
    ['7KQ2M-9TX4C-HB6RN-3WYPD', '7kq2m9tx4chb6rn3wypd', ' 7KQ2M 9TX4C HB6RN 3WYPD\n'],
    '6740214ab06203e7608efd2beec2df4e28afb11bc6add195f81caa173f80f1d6',
  ],
  [['oIabc-defgh-jkmnp-qrstv', 'OLABC-DEFGH-JKMNP-QRSTV'], 'de941e730a2d922dddbd6216bed346804e14c0a6d4d943938fc2954dbd645909'],
]

describe('keys', () => {
  it('reads every accepted form as the same key', () => {
    for (const [forms, hash] of vectors) for (const form of forms) expect(hashKey(form)?.toString('hex'), form).toBe(hash)
  })

  it('rejects anything that is not 20 letters of the alphabet', () => {
    for (const bad of [
      '',
      '7KQ2M-9TX4C-HB6RN-3WYP',
      '7KQ2M-9TX4C-HB6RN-3WYPDD',
      '7KQ2M-9TX4C-HB6RN-3WYPU',
      '7KQ2M-9TX4C-HB6RN-3WYP!',
      'A'.repeat(10_000),
    ]) {
      expect(hashKey(bad), bad.slice(0, 30)).toBeNull()
    }
  })

  it('makes different keys that hash back to themselves', () => {
    const keys = Array.from({ length: 200 }, createKey)
    expect(new Set(keys.map((k) => k.text)).size).toBe(200)
    for (const { text, hash } of keys) {
      expect(text).toMatch(/^[0-9A-HJKMNP-TV-Z]{5}(-[0-9A-HJKMNP-TV-Z]{5}){3}$/)
      expect(hashKey(text)).toEqual(hash)
    }
    // 글자 32개가 모두 나온다. 일부만 나오면 키가 100비트보다 약하다.
    expect(new Set(keys.flatMap((k) => [...k.text.replaceAll('-', '')])).size).toBe(32)
  })

  it('compares whole digests in constant time, so a nearly right key looks like any other', () => {
    compared.length = 0
    const { text, hash } = createKey()
    const last = text.at(-1) === '0' ? '1' : '0'
    expect(sameHash(hash, hashKey(text)!)).toBe(true)
    expect(sameHash(hash, hashKey(text.slice(0, -1) + last)!)).toBe(false)
    expect(sameHash(hash, hashKey('00000-00000-00000-00000')!)).toBe(false)
    expect(compared).toEqual([
      [32, 32],
      [32, 32],
      [32, 32],
    ])
  })
})

describe('recovery codes', () => {
  it('have 75 random bits and read back in every accepted form', () => {
    const codes = Array.from({ length: 200 }, createRecoveryCode)
    expect(new Set(codes.map((c) => c.text)).size).toBe(200)
    for (const { text, hash } of codes) {
      expect(text).toMatch(/^[0-9A-HJKMNP-TV-Z]{5}(-[0-9A-HJKMNP-TV-Z]{5}){2}$/)
      for (const form of [text, text.toLowerCase().replaceAll('-', ' '), text.replaceAll('0', 'o').replaceAll('1', 'l')]) {
        expect(hashRecoveryCode(form)).toEqual(hash)
      }
    }
  })

  it('are never read as a setup or recovery key, nor the other way round', () => {
    expect(hashKey(createRecoveryCode().text)).toBeNull()
    expect(hashRecoveryCode(createKey().text)).toBeNull()
    expect(hashRecoveryCode('482915')).toBeNull()
  })
})
