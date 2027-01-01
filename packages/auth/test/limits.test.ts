import { describe, expect, it } from 'vitest'
import { CodeLimiter, KeyLimiter, LoginLimiter } from '../src/limits.ts'

const MINUTE = 60_000
function clock() {
  let now = 1_000_000
  return { now: () => now, advance: (ms: number) => (now += ms) }
}

describe('LoginLimiter', () => {
  const PUBLIC = '203.0.113.9'
  const attempt = (l: LoginLimiter, login: string, address: string | undefined, browser?: string) => l.begin({ login, address, browser })
  const fail = (l: LoginLimiter, n: number, login: string, address: string | undefined, browser?: string) =>
    Array.from({ length: n }, () => attempt(l, login, address, browser).ok)

  it('stops an address guessing one account, and lets it go after the window', () => {
    const t = clock()
    const l = new LoginLimiter(t.now)
    expect(fail(l, 10, 'owner', PUBLIC).every(Boolean)).toBe(true)
    expect(attempt(l, 'owner', PUBLIC)).toEqual({ ok: false, retryAfterMs: 15 * MINUTE })
    expect(attempt(l, 'owner', '198.51.100.7').ok).toBe(true)
    t.advance(15 * MINUTE)
    expect(attempt(l, 'owner', PUBLIC).ok).toBe(true)
  })

  it('reserves the attempt before the password is compared', () => {
    const l = new LoginLimiter(clock().now)
    const parallel = Array.from({ length: 30 }, () => attempt(l, 'owner', PUBLIC))
    expect(parallel.filter((a) => a.ok)).toHaveLength(10)
  })

  it('gives back only its own slot on success', () => {
    const l = new LoginLimiter(clock().now)
    fail(l, 9, 'owner', PUBLIC)
    for (let i = 0; i < 5; i++) {
      const a = attempt(l, 'owner', PUBLIC)
      if (!a.ok) throw new Error('blocked')
      a.release()
    }
    expect(fail(l, 2, 'owner', PUBLIC)).toEqual([true, false])
  })

  it('stops an address that walks through accounts', () => {
    const l = new LoginLimiter(clock().now)
    for (let i = 0; i < 50; i++) expect(attempt(l, `user${i}`, PUBLIC).ok).toBe(true)
    expect(attempt(l, 'user99', PUBLIC).ok).toBe(false)
  })

  it('does not block a private address as a whole, and groups an IPv6 /64', () => {
    const l = new LoginLimiter(clock().now)
    for (const address of ['172.18.0.5', '::ffff:10.0.0.4', undefined]) {
      for (let i = 0; i < 60; i++) expect(attempt(l, `u${i}`, address).ok).toBe(true)
    }
    for (let i = 0; i < 10; i++) expect(attempt(l, 'owner', `2001:db8:1:2::${i}`).ok).toBe(true)
    expect(attempt(l, 'owner', '2001:db8:1:2:ffff::1').ok).toBe(false)
    expect(attempt(l, 'owner', '2001:db8:1:3::1').ok).toBe(true)
  })

  it('counts a known browser on its own, whatever others do from the same address', () => {
    const l = new LoginLimiter(clock().now)
    // TRUST_PROXY를 빠뜨린 서버: 모두가 프록시의 사설 주소 하나다.
    expect(fail(l, 11, 'owner', '172.18.0.5').at(-1)).toBe(false)
    expect(fail(l, 11, 'owner', '172.18.0.5', 'browser-1')).toEqual([...Array<boolean>(10).fill(true), false])
    expect(attempt(l, 'owner', '172.18.0.5', 'browser-2').ok).toBe(true)
  })

  it('keeps blocked records when flooded with new names', () => {
    const l = new LoginLimiter(clock().now, { maxKeys: 100 })
    fail(l, 10, 'owner', '10.0.0.1')
    for (let i = 0; i < 1_000; i++) attempt(l, `noise${i}`, '10.0.0.1')
    expect(attempt(l, 'owner', '10.0.0.1').ok).toBe(false)
  })
})

describe('KeyLimiter', () => {
  it('counts per address and for the whole server', () => {
    const t = clock()
    const l = new KeyLimiter(t.now)
    for (let i = 0; i < 10; i++) expect(l.wrong('203.0.113.9')).toBe(0)
    expect(l.wrong('203.0.113.9')).toBe(15 * MINUTE)
    for (let i = 0; i < 90; i++) expect(l.wrong(`198.51.100.${i}`)).toBe(0)
    expect(l.wrong('192.0.2.1')).toBe(15 * MINUTE)
    expect(l.begin('192.0.2.1')).toEqual({ ok: false, retryAfterMs: 15 * MINUTE })
    t.advance(15 * MINUTE)
    expect(l.wrong('203.0.113.9')).toBe(0)
  })

  it('counts a private address only for the whole server', () => {
    const l = new KeyLimiter(clock().now)
    for (let i = 0; i < 100; i++) expect(l.wrong('172.18.0.5')).toBe(0)
    expect(l.wrong('172.18.0.5')).toBeGreaterThan(0)
  })
})

describe('CodeLimiter', () => {
  const PUBLIC = '203.0.113.9'
  const fail = (l: CodeLimiter, n: number, attempt: { account: string; address?: string; browser?: string }) =>
    Array.from({ length: n }, () => l.begin({ address: PUBLIC, ...attempt }).ok)

  it('stops an address after ten wrong codes', () => {
    const t = clock()
    const l = new CodeLimiter(t.now)
    expect(fail(l, 11, { account: 'a' })).toEqual([...Array(10).fill(true), false])
    expect(fail(l, 1, { account: 'b' })).toEqual([true])
    t.advance(15 * MINUTE)
    expect(fail(l, 1, { account: 'a' })).toEqual([true])
  })

  it('adds up all strangers for a day, so that changing the address does not help', () => {
    const t = clock()
    const l = new CodeLimiter(t.now)
    for (let i = 0; i < 30; i++) expect(l.begin({ account: 'a', address: `198.51.100.${i}` }).ok).toBe(true)
    const stopped = l.begin({ account: 'a', address: '192.0.2.1' })
    expect(stopped).toEqual({ ok: false, retryAfterMs: 24 * 60 * MINUTE })
    t.advance(24 * 60 * MINUTE)
    expect(l.begin({ account: 'a', address: '192.0.2.1' }).ok).toBe(true)
  })

  it('counts a browser that signed in before on its own', () => {
    const l = new CodeLimiter(clock().now)
    for (let i = 0; i < 30; i++) l.begin({ account: 'a', address: `198.51.100.${i}` })
    expect(fail(l, 11, { account: 'a', browser: 'mine' })).toEqual([...Array(10).fill(true), false])
  })

  it('reserves the attempt first and gives back only its own slot', () => {
    const l = new CodeLimiter(clock().now)
    expect(fail(l, 9, { account: 'a' }).every(Boolean)).toBe(true)
    for (let i = 0; i < 40; i++) {
      const a = l.begin({ account: 'a', address: PUBLIC })
      if (!a.ok) throw new Error('blocked')
      a.release()
    }
    expect(fail(l, 2, { account: 'a' })).toEqual([true, false])
  })
})
