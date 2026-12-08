import { randomBytes } from 'node:crypto'
import { expect, test } from 'vitest'
import { createSecretBox, parseKeyring, SecretBoxError } from '../src/crypto.ts'

const key = () => randomBytes(32).toString('base64')
const box1 = () => createSecretBox(parseKeyring(`k1:${key()}`))

test('round-trips plaintext, including empty and non-ASCII', () => {
  const box = box1()
  for (const s of ['s', '', '비밀값 🔐\n']) expect(box.decrypt(box.encrypt(s))).toBe(s)
})

test('token format is sb1:<keyId>:<base64url>', () => {
  const t = box1().encrypt('hello')
  expect(t).toMatch(/^sb1:k1:[A-Za-z0-9_-]+$/)
  // iv 12 + plaintext 5 + tag 16
  expect(Buffer.from(t.split(':')[2]!, 'base64url').length).toBe(33)
})

test('same plaintext encrypts to different tokens', () => {
  const box = box1()
  expect(box.encrypt('s')).not.toBe(box.encrypt('s'))
})

test('aad binds the token to its context', () => {
  const box = box1()
  const t = box.encrypt('s', 'webhook_endpoint.secret')
  expect(box.decrypt(t, 'webhook_endpoint.secret')).toBe('s')
  expect(() => box.decrypt(t, 'sso.private_key')).toThrow(SecretBoxError)
  expect(() => box.decrypt(t)).toThrow(SecretBoxError)
})

test('a tampered token fails with SecretBoxError', () => {
  const box = box1()
  const t = box.encrypt('s')
  const last = t.at(-1)!
  const tampered = t.slice(0, -1) + (last === 'A' ? 'B' : 'A')
  expect(() => box.decrypt(tampered)).toThrow(SecretBoxError)
})

test('malformed tokens fail with SecretBoxError', () => {
  const box = box1()
  for (const t of ['', 'garbage', 'sb2:k1:AAAA', 'sb1:k1', 'sb1:k1:', 'sb1:k1:AAAA', 'sb1:k1:a:b']) {
    expect(() => box.decrypt(t), t).toThrow(SecretBoxError)
  }
})

test('unknown key id fails without echoing the token', () => {
  const t = box1().encrypt('PLAINTEXT-SECRET')
  const other = createSecretBox(parseKeyring(`k9:${key()}`))
  let message = ''
  try {
    other.decrypt(t)
  } catch (e) {
    expect(e).toBeInstanceOf(SecretBoxError)
    message = (e as Error).message
  }
  expect(message).not.toBe('')
  expect(message).not.toContain(t)
  expect(message).not.toContain('PLAINTEXT-SECRET')
})

test('key rotation: old tokens still decrypt and are flagged, new tokens use the primary key', () => {
  const k1 = key()
  const old = createSecretBox(parseKeyring(`k1:${k1}`)).encrypt('s')
  const box = createSecretBox(parseKeyring(`k2:${key()},k1:${k1}`))
  expect(box.decrypt(old)).toBe('s')
  expect(box.needsRotation(old)).toBe(true)
  const fresh = box.encrypt('s')
  expect(fresh.startsWith('sb1:k2:')).toBe(true)
  expect(box.needsRotation(fresh)).toBe(false)
})

test('needsRotation is false-safe for malformed tokens', () => {
  expect(() => box1().needsRotation('garbage')).toThrow(SecretBoxError)
})

test('parseKeyring returns the first entry as primary', () => {
  const ring = parseKeyring(`a:${key()},b-2_:${key()}`)
  expect(ring.primaryId).toBe('a')
  expect([...ring.keys.keys()]).toEqual(['a', 'b-2_'])
  expect(ring.keys.get('a')!.length).toBe(32)
})

test('parseKeyring errors never contain the given key material', () => {
  const bad = [
    'k1:short',
    'k1:',
    ':' + key(),
    'k1',
    '',
    `k1:${key()},`,
    `k 1:${key()}`,
    `${'x'.repeat(33)}:${key()}`,
    `k1:${key()}!!`,
    // 올바른 base64 접두어 뒤에 쓰레기: 느슨한 디코더는 앞부분만 읽는다
    `k1:${key()}###garbage`,
    `k1:${Buffer.alloc(31).toString('base64')}`,
    `k1:${Buffer.alloc(33).toString('base64')}`,
  ]
  for (const v of bad) {
    let err: unknown
    try {
      parseKeyring(v)
    } catch (e) {
      err = e
    }
    expect(err, v).toBeInstanceOf(SecretBoxError)
    const msg = (err as Error).message
    const material = v.split(/[:,]/).filter((p) => p.length >= 5)
    for (const m of material) expect(msg).not.toContain(m)
  }
})

test('parseKeyring rejects a duplicate id', () => {
  expect(() => parseKeyring(`k1:${key()},k1:${key()}`)).toThrow(/중복/)
})

test('parseKeyring rejects non-canonical base64', () => {
  // 마지막 문자의 남는 비트가 0이 아닌 값
  const k = Buffer.alloc(32).toString('base64') // AAAA...A=
  const nonCanonical = k.slice(0, -2) + 'B='
  expect(() => parseKeyring(`k1:${nonCanonical}`)).toThrow(SecretBoxError)
})
