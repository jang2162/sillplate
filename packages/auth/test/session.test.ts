import { startPostgres } from '@sillplate/testing'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { completedAuth, jar, PASSWORD, rolesDatabase, SECRET, startAuth } from './helpers.ts'
import type { TestDb } from './helpers.ts'

let server: Awaited<ReturnType<typeof startPostgres>>
let open: TestDb[] = []
beforeAll(async () => {
  server = await startPostgres()
}, 180_000)
afterEach(async () => {
  for (const db of open) await db.close()
  open = []
})
afterAll(async () => {
  await server?.stop()
})

async function database(): Promise<TestDb> {
  const db = await rolesDatabase(server.url)
  open.push(db)
  return db
}

const SIGN_IN = '/api/auth/sign-in'
const SESSION = '/api/auth/session'
const CHANGE = '/api/auth/change-password'
const NEW_PASSWORD = 'another long passphrase 42'
const owner = { login: 'owner.one', password: PASSWORD }

describe('sign-in', () => {
  it('accepts the username in any case and answers with the account, never the session value', async () => {
    const db = await database()
    const { call, events } = await completedAuth(db)
    const done = await call.post(SIGN_IN, { login: ' OWNER.one ', password: PASSWORD }, { headers: { 'user-agent': 'Test Browser' } })
    expect(done).toMatchObject({
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
      body: { status: 'signed_in', user: { username: 'owner.one', role: 'admin', email: null } },
    })
    const { rows } = await db.pool.query('SELECT token, ip_address, user_agent FROM core.session ORDER BY created_at DESC LIMIT 1')
    expect(rows[0]).toMatchObject({ ip_address: '203.0.113.9', user_agent: 'Test Browser' })
    expect(JSON.stringify(done.body)).not.toContain(rows[0].token)
    expect(events.at(-1)).toMatchObject({
      action: 'auth.login_succeeded',
      outcome: 'success',
      user: { username: 'owner.one' },
      address: '203.0.113.9',
    })
  })

  it('answers the same for a wrong password, an unknown name and an email nobody may use', async () => {
    const db = await database()
    const { call, events } = await completedAuth(db)
    await db.pool.query(`UPDATE core."user" SET email = 'owner@example.com'`)
    const attempts = [
      { login: 'owner.one', password: 'wrong wrong wrong' },
      { login: 'nobody', password: PASSWORD },
      { login: 'owner@example.com', password: PASSWORD },
      { login: 'nobody@example.com', password: PASSWORD },
      { login: 'nobody@noemail.invalid', password: PASSWORD },
      { login: '', password: PASSWORD },
      { login: 'owner.one', password: 'x'.repeat(2000) },
    ]
    const replies = []
    for (const body of attempts) replies.push(await call.post(SIGN_IN, body))
    for (const reply of replies) expect(reply).toEqual(replies[0])
    expect(replies[0]).toMatchObject({ status: 401, cookies: [], body: { code: 'unauthenticated', reason: 'invalid_credentials' } })
    // 로그인 칸에 비밀번호를 친 것일 수 있어 친 글자를 기록하지 않는다.
    expect(JSON.stringify(events)).not.toContain('nobody')
  })

  it('does the same work for an unknown name as for a wrong password', async () => {
    const db = await database()
    let hashed = 0
    const password = {
      hash: async (p: string) => (hashed++, `old:${p}`),
      verify: async (h: string, p: string) => (hashed++, h === `old:${p}`),
    }
    const { call } = await completedAuth(db, { previous: { password } })
    for (const login of ['owner.one', 'nobody', 'nobody@example.com']) {
      hashed = 0
      await call.post(SIGN_IN, { login, password: 'wrong wrong wrong' })
      expect(hashed, login).toBe(1)
    }
  })

  it('accepts a verified email and an email carried over as a sign-in name', async () => {
    const db = await database()
    const { call } = await completedAuth(db)
    await db.pool.query(`UPDATE core."user" SET email = 'owner@example.com', email_verified = true`)
    expect((await call.post(SIGN_IN, { login: 'Owner@Example.com', password: PASSWORD })).body.user.email).toBe('owner@example.com')
    await db.pool.query(`UPDATE core."user" SET email_verified = false, email_sign_in = true`)
    expect((await call.post(SIGN_IN, { login: 'owner@example.com', password: PASSWORD })).status).toBe(200)
  })

  it('takes composed and decomposed Korean as the same password', async () => {
    const db = await database()
    const { call, key } = await startAuth(db, { previous: undefined })
    const password = '열두글자비밀번호입니다요'
    const setup = { key: key(), organizationName: 'x', username: 'owner.one', password: password.normalize('NFC') }
    expect((await call.post('/api/auth/setup', setup)).status).toBe(200)
    for (const form of ['NFC', 'NFD'] as const) {
      expect((await call.post(SIGN_IN, { login: 'owner.one', password: password.normalize(form) })).status, form).toBe(200)
    }
  })

  it('does not shut people out when the service fails to record an event', async () => {
    const { call, warnings } = await completedAuth(await database(), { onEvent: () => Promise.reject(new Error('audit table is full')) })
    expect((await call.post(SIGN_IN, owner)).status).toBe(200)
    expect(warnings.at(-1)).toContain('audit table is full')
  })

  it('refuses http and other sites', async () => {
    const { call } = await completedAuth(await database())
    expect((await call.post(SIGN_IN, owner, { headers: { origin: 'http://stamp.example.com' } })).body.reason).toBe('https_required')
    expect((await call.post(SIGN_IN, owner, { headers: { 'sec-fetch-site': 'same-site' } })).body.reason).toBe('cross_origin')
  })
})

describe('the session', () => {
  it('lives in one HttpOnly, SameSite=Lax, Secure cookie named after the service', async () => {
    const { done } = await completedAuth(await database())
    const session = done.cookies.find((c) => c.includes('session_token='))!
    expect(session).toMatch(/^__Secure-mintage-stamp\.session_token=/)
    for (const attribute of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/', 'Max-Age=2592000'])
      expect(session.split('; '), attribute).toContain(attribute)
    expect(session).not.toMatch(/domain/i)
    const mark = done.cookies.find((c) => c.includes('known_browser='))!
    for (const attribute of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/api/auth'])
      expect(mark.split('; '), attribute).toContain(attribute)
  })

  it('cannot be entered with what the database holds', async () => {
    const db = await database()
    const { call, cookie, auth } = await completedAuth(db)
    const { rows } = await db.pool.query('SELECT id, token FROM core.session')
    const { id, token } = rows[0] as { id: string; token: string }
    const name = cookie.split('=', 1)[0]!
    const signature = decodeURIComponent(cookie.split('; ')[0]!).split('.').at(-1)!
    for (const value of [
      token,
      `${token}.`,
      `${token}.${token}`,
      `${token}.${'A'.repeat(43)}=`,
      `${id}.${signature}`,
      `${token}.${signature.slice(0, -4)}AAA=`,
    ]) {
      expect((await call.get(SESSION, { cookie: `${name}=${encodeURIComponent(value)}` })).status, value).toBe(401)
    }
    const signed = decodeURIComponent(cookie.slice(name.length + 1).split(';')[0]!)
    for (const value of [token, signed]) {
      expect((await call.get(SESSION, { headers: { authorization: `Bearer ${value}` } })).status).toBe(401)
      const request = { method: 'GET', path: '/api/v1/notes', headers: { authorization: `Bearer ${value}` } }
      expect((await auth.authenticate(request)).value).toBeNull()
    }
    // 같은 쿠키도 AUTH_SECRET이 다르면 통하지 않는다.
    const other = await startAuth(db, {}, { AUTH_SECRET: SECRET.toUpperCase() })
    expect((await other.call.get(SESSION, { cookie })).status).toBe(401)
    expect((await call.get(SESSION, { cookie })).status).toBe(200)
  })

  it('ends at sign-out and after its time', async () => {
    const db = await database()
    const { call, cookie } = await completedAuth(db, { session: { days: 12 } })
    const second = jar((await call.post(SIGN_IN, owner)).cookies)
    const out = await call.post('/api/auth/sign-out', undefined, { cookie })
    expect(out.status).toBe(204)
    expect(jar(out.cookies)).toBe('')
    expect(out.cookies.length).toBeGreaterThan(0)
    expect((await call.get(SESSION, { cookie })).status).toBe(401)
    expect((await call.get(SESSION, { cookie: second })).status).toBe(200)
    await db.pool.query("UPDATE core.session SET expires_at = now() - interval '1 second'")
    expect((await call.get(SESSION, { cookie: second })).status).toBe(401)
  })

  it('is extended once a day, with a new cookie for the response', async () => {
    const db = await database()
    const { call, cookie } = await completedAuth(db, { session: { days: 12 } })
    expect((await call.get(SESSION, { cookie })).cookies).toEqual([])
    await db.pool.query("UPDATE core.session SET expires_at = now() + interval '10 days'")
    const read = await call.get(SESSION, { cookie })
    expect(read.cookies.join()).toContain('session_token=')
    expect(Date.parse(read.body.expiresAt) - Date.now()).toBeGreaterThan(11.9 * 86_400_000)
  })

  it('does not let another site change anything, and lets it read nothing new', async () => {
    const { auth, cookie } = await completedAuth(await database())
    const request = (method: string, headers: Record<string, string>) => ({
      method,
      path: '/api/v1/notes',
      headers: { host: 'stamp.example.com', cookie, ...headers },
    })
    const evil = { origin: 'https://evil.example' }
    await expect(auth.authenticate(request('POST', evil))).rejects.toMatchObject({ status: 403, reason: 'cross_origin' })
    await expect(auth.authenticate(request('GET', { ...evil, upgrade: 'websocket' }))).rejects.toMatchObject({ status: 403 })
    expect((await auth.authenticate(request('GET', evil))).value?.user.username).toBe('owner.one')
    expect((await auth.authenticate(request('POST', { origin: 'https://stamp.example.com' }))).value?.user.username).toBe('owner.one')
    // 쿠키가 없는 요청은 다른 화면인지 따지지 않는다. 서비스의 토큰 확인이 답한다.
    expect((await auth.authenticate({ method: 'POST', path: '/x', headers: evil })).value).toBeNull()
  })
})

describe('changing the password', () => {
  it('ends every other session of the person and keeps this one', async () => {
    const db = await database()
    const { call, cookie, auth, events } = await completedAuth(db)
    const other = jar((await call.post(SIGN_IN, owner)).cookies)
    await auth.createAdmin({ username: 'second', password: PASSWORD })
    const colleague = jar((await call.post(SIGN_IN, { login: 'second', password: PASSWORD })).cookies)

    const body = { currentPassword: PASSWORD, newPassword: NEW_PASSWORD }
    expect((await call.post(CHANGE, body)).status).toBe(401)
    expect((await call.post(CHANGE, { ...body, currentPassword: 'wrong wrong wrong' }, { cookie })).body.reason).toBe('invalid_credentials')
    expect((await call.post(CHANGE, { ...body, newPassword: 'short' }, { cookie })).body.errors).toMatchObject([
      { path: 'newPassword', code: 'too_short' },
    ])
    expect((await call.post(CHANGE, body, { cookie, headers: { origin: 'https://evil.example' } })).body.reason).toBe('cross_origin')
    expect((await call.post(CHANGE, body, { cookie })).status).toBe(204)

    expect((await call.get(SESSION, { cookie })).status).toBe(200)
    expect((await call.get(SESSION, { cookie: other })).status).toBe(401)
    expect((await call.get(SESSION, { cookie: colleague })).status).toBe(200)
    expect((await call.post(SIGN_IN, owner)).status).toBe(401)
    expect((await call.post(SIGN_IN, { ...owner, password: NEW_PASSWORD })).status).toBe(200)
    expect(events.map((e) => e.action)).toContain('auth.password_changed')
  })

  it('cannot be used to guess the current password', async () => {
    const { call, cookie } = await completedAuth(await database())
    const guess = { currentPassword: 'wrong wrong wrong', newPassword: NEW_PASSWORD }
    for (let i = 0; i < 10; i++) expect((await call.post(CHANGE, guess, { cookie })).status).toBe(401)
    expect((await call.post(CHANGE, { ...guess, currentPassword: PASSWORD }, { cookie })).status).toBe(429)
  })
})

describe('guessing passwords', () => {
  const wrong = { login: 'owner.one', password: 'wrong wrong wrong' }
  const PROXY = { remoteAddress: '172.18.0.5', headers: { 'x-forwarded-for': '203.0.113.50' } }

  it('without TRUST_PROXY an outsider shares one address with everyone, so a new browser is shut out', async () => {
    const { call, warnings } = await completedAuth(await database())
    for (let i = 0; i < 10; i++) expect((await call.post(SIGN_IN, wrong, PROXY)).status).toBe(401)
    expect(await call.post(SIGN_IN, wrong, PROXY)).toMatchObject({ status: 429, body: { reason: 'too_many_attempts' } })
    // 맞는 비밀번호라도 처음 보는 브라우저는 막힌다. 공격자의 요청과 구별할 것이 없다.
    expect((await call.post(SIGN_IN, owner, PROXY)).status).toBe(429)
    expect(warnings.filter((w) => w.includes('TRUST_PROXY'))).toHaveLength(1)
    expect(warnings[0]).toContain('172.18.0.5')
  })

  it('but the browser that signed in before is counted on its own', async () => {
    const { call, cookie, done } = await completedAuth(await database())
    await Promise.all(Array.from({ length: 40 }, () => call.post(SIGN_IN, wrong, PROXY)))
    const mark = jar(done.cookies.filter((c) => c.includes('known_browser')))
    expect((await call.post(SIGN_IN, owner, { ...PROXY, cookie: mark })).status).toBe(200)
    // 로그아웃해도 표시는 남는다.
    const out = await call.post('/api/auth/sign-out', undefined, { cookie })
    expect(out.cookies.join()).not.toContain('known_browser')
    // 표시로 로그인할 수는 없고, 훔쳐도 15분에 10번이다.
    expect((await call.get(SESSION, { cookie: mark })).status).toBe(401)
    const guesses = []
    for (let i = 0; i < 12; i++) guesses.push((await call.post(SIGN_IN, wrong, { ...PROXY, cookie: mark })).status)
    expect(guesses).toEqual([...Array<number>(10).fill(401), 429, 429])
  })

  it('a mark does not help with someone else’s account', async () => {
    const { auth, call, done } = await completedAuth(await database())
    await auth.createAdmin({ username: 'second', password: PASSWORD })
    const mark = jar(done.cookies.filter((c) => c.includes('known_browser')))
    const guess = { login: 'second', password: 'wrong wrong wrong' }
    for (let i = 0; i < 10; i++) await call.post(SIGN_IN, guess, { ...PROXY, cookie: i % 2 ? mark : undefined })
    expect((await call.post(SIGN_IN, guess, { ...PROXY, cookie: mark })).status).toBe(429)
  })

  it('with TRUST_PROXY every address is counted apart', async () => {
    const { call, warnings } = await completedAuth(await database(), {}, { TRUST_PROXY: '172.16.0.0/12' })
    for (let i = 0; i < 11; i++) await call.post(SIGN_IN, wrong, PROXY)
    expect((await call.post(SIGN_IN, wrong, PROXY)).status).toBe(429)
    expect((await call.post(SIGN_IN, owner, { ...PROXY, headers: { 'x-forwarded-for': '198.51.100.20' } })).status).toBe(200)
    expect(warnings).toEqual([])
  })
})
