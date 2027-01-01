import { trustsProxy } from '@sillplate/http'
import { describe, expect, it } from 'vitest'
import { browserMarks, cameOverHttps, fromAnotherOrigin, normalizePath, readCookie } from '../src/request.ts'
import type { AuthRequest } from '../src/request.ts'

const PUBLIC_URL = 'https://stamp.example.com'
const request = (headers: Record<string, string>, extra: Partial<AuthRequest> = {}): AuthRequest => ({
  method: 'POST',
  path: '/api/auth/setup',
  headers: { host: 'stamp.example.com', ...headers },
  remoteAddress: '172.18.0.5',
  ...extra,
})

describe('fromAnotherOrigin', () => {
  const foreign = (headers: Record<string, string>, extra?: Partial<AuthRequest>) => fromAnotherOrigin(request(headers, extra), PUBLIC_URL)

  it('trusts Sec-Fetch-Site first', () => {
    expect(foreign({ 'sec-fetch-site': 'same-origin', origin: 'https://evil.example' })).toBe(false)
    expect(foreign({ 'sec-fetch-site': 'none' })).toBe(false)
    expect(foreign({ 'sec-fetch-site': 'same-site', origin: 'https://other.example.com' })).toBe(true)
    expect(foreign({ 'sec-fetch-site': 'cross-site' })).toBe(true)
  })

  it('falls back to the Origin host', () => {
    expect(foreign({ origin: 'https://evil.example' })).toBe(true)
    expect(foreign({ origin: 'null' })).toBe(true)
    expect(foreign({ origin: 'https://stamp.example.com' })).toBe(false)
    // 다른 주소로 접속한 화면도 자기 주소로 보내면 같은 화면이다.
    expect(foreign({ origin: 'http://192.168.0.5:3000', host: '192.168.0.5:3000' })).toBe(false)
    // 프록시가 Host를 바꿔도 공개 주소와 맞으면 된다.
    expect(foreign({ origin: 'https://stamp.example.com', host: 'app:3000' })).toBe(false)
    expect(foreign({ origin: 'https://alias.example.net', host: 'app:3000', 'x-forwarded-host': 'alias.example.net' })).toBe(false)
  })

  it('lets a client that is not a browser through', () => {
    expect(foreign({})).toBe(false)
  })
})

describe('cameOverHttps', () => {
  const https = (trust: string | undefined, headers: Record<string, string>, extra?: Partial<AuthRequest>) =>
    cameOverHttps(request(headers, extra), trustsProxy(trust))

  it('believes the Origin scheme of a browser, without any trusted proxy', () => {
    expect(https(undefined, { origin: 'https://stamp.example.com' })).toBe(true)
    expect(https(undefined, { origin: 'http://stamp.example.com' })).toBe(false)
    // 80번에서도 https라고 붙이는 프록시가 있다. 화면의 주소가 답이다.
    expect(https('172.16.0.0/12', { origin: 'http://stamp.example.com', 'x-forwarded-proto': 'https' })).toBe(false)
  })

  it('reads X-Forwarded-Proto only from a trusted proxy, and only its last value', () => {
    expect(https(undefined, { 'x-forwarded-proto': 'https' })).toBe(false)
    expect(https('10.0.0.0/8', { 'x-forwarded-proto': 'https' })).toBe(false)
    expect(https('172.16.0.0/12', { 'x-forwarded-proto': 'https' })).toBe(true)
    expect(https('172.16.0.0/12', { 'x-forwarded-proto': 'https, http' })).toBe(false)
    expect(https('172.16.0.0/12', { 'x-forwarded-proto': 'http, https' })).toBe(true)
    expect(https('172.16.0.0/12', {})).toBe(false)
  })

  it('accepts a TLS socket', () => {
    expect(https(undefined, {}, { encrypted: true })).toBe(true)
  })
})

it('normalizePath sees through case, repeated slashes and escapes', () => {
  for (const path of ['/api/v1/x', '/API/v1/x', '//api//v1/x', '/%61pi/v1/x', '/a%50i/v1/x'])
    expect(normalizePath(path), path).toBe('/api/v1/x')
  expect(normalizePath('/%')).toBeNull()
  expect(normalizePath('/api%2fv1')).toBe('/api/v1')
})

it('readCookie returns one cookie by its exact name', () => {
  const r = request({ cookie: 'a=1; notes.session=x%3Dy; b=2' })
  expect([readCookie(r, 'a'), readCookie(r, 'notes.session'), readCookie(r, 'session'), readCookie(request({}), 'a')]).toEqual([
    '1',
    'x=y',
    undefined,
    undefined,
  ])
})

describe('browserMarks', () => {
  const USER = '0193a5c0-1111-7000-8000-000000000001'
  const OTHER = '0193a5c0-1111-7000-8000-000000000002'
  const DAY = 86_400_000

  it('recognizes only its own unexpired mark of the same person', () => {
    let now = Date.parse('2027-01-01T00:00:00Z')
    const marks = browserMarks('s'.repeat(32), () => now)
    const mark = marks.create(USER)
    expect(mark).not.toContain('sssss')
    const id = marks.read(mark, USER)
    expect(id).toMatch(/.{16,}/)
    expect(marks.read(marks.create(USER), USER)).not.toBe(id)
    expect(marks.read(mark, OTHER)).toBeUndefined()
    expect(browserMarks('t'.repeat(32), () => now).read(mark, USER)).toBeUndefined()
    for (const bad of [undefined, '', 'x', mark.slice(0, -2), mark.replace(USER, OTHER), `${mark}.x`])
      expect(marks.read(bad, USER)).toBeUndefined()
    now += 181 * DAY
    expect(marks.read(mark, USER)).toBeUndefined()
  })
})
