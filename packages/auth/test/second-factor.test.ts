import { startPostgres } from '@sillplate/testing'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
  authenticatorClock,
  client,
  completedAuth,
  jar,
  PASSWORD,
  recordQueries,
  rolesDatabase,
  SECOND_FACTOR,
  secondFactorAuth,
  SETUP,
  silentAuth,
  startAuth,
} from './helpers.ts'
import type { Reply, TestDb } from './helpers.ts'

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
const SECOND = '/api/auth/sign-in/second-factor'
const SESSION = '/api/auth/session'
const SECURITY = '/api/auth/security'
const TOTP_SETUP = '/api/auth/totp/setup'
const TOTP = '/api/auth/totp'
const TOTP_REMOVE = '/api/auth/totp/remove'
const CODES = '/api/auth/recovery-codes'
const CONFIRM = '/api/auth/confirm'
const CHANGE = '/api/auth/change-password'
const RECOVER = '/api/auth/recover'
const owner = { login: 'owner.one', password: PASSWORD }
const NEW_PASSWORD = 'another long passphrase 42'

const sessionCount = async (db: TestDb) => Number((await db.pool.query('SELECT count(*) FROM core.session')).rows[0].count)

/** 비밀번호만 낸 사람이 받은 답. 세션도, 로그인한 브라우저의 표시도 없어야 한다. */
function expectNotSignedIn(reply: Reply) {
  expect(reply.status).toBe(200)
  expect(reply.body.status).not.toBe('signed_in')
  expect(reply.body.user).toBeUndefined()
  expect(reply.cookies.join()).not.toMatch(/session_token|known_browser/)
}

describe('turning on an authenticator app', () => {
  it('starts with the code that proves the app works, and keeps only this browser signed in', async () => {
    const db = await database()
    const clock = authenticatorClock()
    const { call, cookie, events } = await completedAuth(db, { secondFactor: SECOND_FACTOR })
    const other = jar((await call.post(SIGN_IN, owner)).cookies)
    const setup = await call.post(TOTP_SETUP, {}, { cookie })
    expect(setup).toMatchObject({ status: 200, headers: { 'Cache-Control': 'no-store' } })
    expect(setup.body.secret).toMatch(/^[A-Z2-7]{32}$/)
    expect(setup.body.uri).toBe(
      `otpauth://totp/mintage-stamp:owner.one%40stamp.example.com?secret=${setup.body.secret}&issuer=mintage-stamp`,
    )

    // 확인하기 전에는 아무것도 켜지지 않는다.
    expect((await call.post(SIGN_IN, owner)).body.status).toBe('signed_in')
    const wrong = await call.post(TOTP, { state: setup.body.state, code: '000000' }, { cookie })
    expect(wrong).toMatchObject({ status: 401, body: { reason: 'second_factor_invalid' } })

    const done = await call.post(TOTP, { state: setup.body.state, code: clock.next(setup.body.secret) }, { cookie })
    expect(done).toMatchObject({ status: 200, headers: { 'Cache-Control': 'no-store' } })
    expect(new Set(done.body.recoveryCodes).size).toBe(10)
    expect((await call.get(SESSION, { cookie })).status).toBe(200)
    expect((await call.get(SESSION, { cookie: other })).status).toBe(401)
    expect(events.at(-1)).toMatchObject({ action: 'auth.mfa_enrolled', user: { username: 'owner.one' } })
    expect((await call.get(SECURITY, { cookie })).body).toMatchObject({ required: false, recoveryCodesLeft: 10, passkeys: [] })
  })

  it('leaves no secret and no recovery code in the database, the queries or the events', async () => {
    const db = await database()
    const queries = recordQueries()
    const { secret, recoveryCodes, events } = await secondFactorAuth(db)
    const tables = await Promise.all(
      ['totp', 'recovery_code', 'account', 'user'].map((t) => db.pool.query(`SELECT t::text FROM core."${t}" t`)),
    )
    const everything = JSON.stringify([queries(), events, tables.map((t) => t.rows)])
    for (const code of recoveryCodes) for (const form of [code, code.replaceAll('-', '')]) expect(everything).not.toContain(form)
    expect(everything).not.toContain(secret)
    expect(tables[1]!.rows).toHaveLength(10)
  })

  it('refuses a setup that belongs to another person or is too old', async () => {
    const db = await database()
    const clock = authenticatorClock()
    const { auth, call, cookie } = await completedAuth(db, { secondFactor: SECOND_FACTOR })
    await auth.createAdmin({ username: 'second', password: PASSWORD })
    const second = jar((await call.post(SIGN_IN, { login: 'second', password: PASSWORD })).cookies)
    const { secret, state } = (await call.post(TOTP_SETUP, {}, { cookie })).body
    expect((await call.post(TOTP, { state, code: clock.next(secret) }, { cookie: second })).status).toBe(401)
    for (const bad of ['', 'x', `${state}x`])
      expect((await call.post(TOTP, { state: bad, code: clock.next(secret) }, { cookie })).status).toBe(401)
    await call.post(CONFIRM, { password: PASSWORD }, { cookie })
    clock.advance(31 * 60_000)
    await call.post(CONFIRM, { password: PASSWORD }, { cookie })
    expect((await call.post(TOTP, { state, code: clock.next(secret) }, { cookie })).body.reason).toBe('setup_expired')
  })
})

describe('an account with a second factor never opens with the password alone', () => {
  it('at sign-in: no session is made, not even for a moment', async () => {
    const db = await database()
    const { call, events } = await secondFactorAuth(db)
    const before = await sessionCount(db)
    const queries = recordQueries()
    const reply = await call.post(SIGN_IN, owner)
    expectNotSignedIn(reply)
    expect(reply.body).toEqual({ status: 'second_factor_required', methods: ['totp', 'recovery_code'] })
    expect(queries().filter((q) => /insert into "?core"?\."?session/i.test(q))).toEqual([])
    expect(await sessionCount(db)).toBe(before)
    expect(events.at(-1)).toMatchObject({ action: 'auth.mfa_requested', user: { username: 'owner.one' } })
    // 앞 단계의 쿠키로는 아무것도 열리지 않는다.
    const step = jar(reply.cookies)
    expect(step).not.toBe('')
    for (const path of [SESSION, SECURITY]) expect((await call.get(path, { cookie: step })).status, path).toBe(401)
    for (const path of [CHANGE, CODES, TOTP_REMOVE, TOTP_SETUP, CONFIRM]) {
      expect(
        (await call.post(path, { currentPassword: PASSWORD, newPassword: NEW_PASSWORD, password: PASSWORD }, { cookie: step })).status,
        path,
      ).toBe(401)
    }
  })

  it('from a command-line client that sends the password', async () => {
    const { call } = await secondFactorAuth(await database())
    const headers = { origin: '', 'user-agent': 'some-cli/1.0' }
    const reply = await call.post(SIGN_IN, owner, { headers, encrypted: true })
    expectNotSignedIn(reply)
  })

  it('after a recovery link', async () => {
    const db = await database()
    const { auth, call } = await secondFactorAuth(db)
    const { key } = await auth.createRecoveryLink('owner.one')
    expect((await call.post('/api/auth/recover/check', { key })).body.resetsSecondFactor).toBe(false)
    const done = await call.post(RECOVER, { key, password: NEW_PASSWORD })
    expect(done.status).toBe(204)
    expect(done.cookies.join()).not.toContain('session_token')
    expect(await sessionCount(db)).toBe(0)
    expectNotSignedIn(await call.post(SIGN_IN, { ...owner, password: NEW_PASSWORD }))
  })

  it('after the password is changed', async () => {
    const { call, cookie } = await secondFactorAuth(await database())
    const changed = await call.post(CHANGE, { currentPassword: PASSWORD, newPassword: NEW_PASSWORD }, { cookie })
    expect(changed.status).toBe(204)
    expect(changed.cookies.join()).not.toContain('known_browser')
    expect((await call.get(SESSION, { cookie })).status).toBe(200)
    expectNotSignedIn(await call.post(SIGN_IN, { ...owner, password: NEW_PASSWORD }))
  })

  it('with a cookie of the previous login', async () => {
    const db = await database()
    let old: string | null = null
    const revoked: string[] = []
    const sessions = {
      find: async () => old,
      revoke: async () => [],
      revokeAll: async (_client: unknown, userId: string) => void revoked.push(userId),
    }
    const { call, done } = await secondFactorAuth(db, { previous: { ...fast, sessions } })
    // 켜는 순간 옛 로그인의 세션도 끊는다.
    expect(revoked).toEqual([done.body.user.id])
    old = done.body.user.id
    const before = await sessionCount(db)
    expect((await call.get(SESSION, { cookie: 'old_session=abc' })).status).toBe(401)
    expect(await sessionCount(db)).toBe(before)
  })

  it('with a session that did not pass it, such as one an older version made', async () => {
    const db = await database()
    const { call, cookie } = await secondFactorAuth(db)
    expect((await call.get(SESSION, { cookie })).status).toBe(200)
    await db.pool.query('UPDATE core.session SET second_factor = false')
    expect((await call.get(SESSION, { cookie })).status).toBe(401)
    expect((await call.post(CHANGE, { currentPassword: PASSWORD, newPassword: NEW_PASSWORD }, { cookie })).status).toBe(401)
  })

  it('in a version that does not know about it: the stored hash no longer verifies', async () => {
    const db = await database()
    const stored = async () => (await db.pool.query('SELECT password FROM core.account')).rows[0].password as string
    const { call, cookie, auth } = await secondFactorAuth(db)
    expect(await stored()).toMatch(/^second-factor:fast:/)
    await call.post(CHANGE, { currentPassword: PASSWORD, newPassword: NEW_PASSWORD }, { cookie })
    expect(await stored()).toMatch(/^second-factor:fast:/)
    const { key } = await auth.createRecoveryLink('owner.one')
    await call.post(RECOVER, { key, password: PASSWORD })
    expect(await stored()).toMatch(/^second-factor:fast:/)
  })

  it('when the server no longer offers second factors, or lost the key of the secrets', async () => {
    const db = await database()
    const { recoveryCodes } = await secondFactorAuth(db)
    for (const secondFactor of [undefined, { encryptionKeys: `k2:${Buffer.alloc(32, 8).toString('base64')}` }]) {
      const { call, warnings } = await startAuth(db, { secondFactor })
      const reply = await call.post(SIGN_IN, owner)
      expectNotSignedIn(reply)
      const code = await call.post(SECOND, { code: '123456' }, { cookie: jar(reply.cookies) })
      expect(code.status).toBe(401)
      if (secondFactor) expect(warnings.join('\n')).toContain('SECRET_ENCRYPTION_KEYS')
      // 키를 잃어도 복구 코드는 통한다.
      const entered = await call.post(SECOND, { recoveryCode: recoveryCodes.pop() }, { cookie: jar(reply.cookies) })
      expect(entered.body.status).toBe('signed_in')
    }
  })
})

const fast = {
  password: { hash: async (p: string) => `fast:${p.length}:${p}`, verify: async (h: string, p: string) => h === `fast:${p.length}:${p}` },
}

describe('the second step', () => {
  it('opens with the code of the app, once', async () => {
    const db = await database()
    const { call, code, events } = await secondFactorAuth(db)
    const first = await call.post(SIGN_IN, owner)
    const now = code()
    const done = await call.post(SECOND, { code: now }, { cookie: jar(first.cookies) })
    expect(done).toMatchObject({ status: 200, body: { status: 'signed_in', user: { username: 'owner.one' } } })
    expect(done.cookies.join()).toMatch(/known_browser/)
    expect(events.at(-1)).toMatchObject({ action: 'auth.login_succeeded', method: 'totp' })
    const session = jar(first.cookies, done.cookies)
    expect(session).not.toContain('sign_in_step')
    expect((await call.get(SESSION, { cookie: session })).status).toBe(200)
    // 어깨너머로 본 코드를 30초 안에 다시 써도 안 된다.
    const again = await call.post(SIGN_IN, owner)
    expect((await call.post(SECOND, { code: now }, { cookie: jar(again.cookies) })).body.reason).toBe('second_factor_invalid')
  })

  it('does not open with the code that turned it on', async () => {
    const { call, clock, secret } = await secondFactorAuth(await database())
    const cookie = jar((await call.post(SIGN_IN, owner)).cookies)
    expect((await call.post(SECOND, { code: clockless(clock, secret) }, { cookie })).status).toBe(401)
    expect((await call.post(SECOND, { code: clock.next(secret) }, { cookie })).status).toBe(200)
  })

  it('lets one of two requests with the same code in', async () => {
    const { call, code } = await secondFactorAuth(await database())
    const cookie = jar((await call.post(SIGN_IN, owner)).cookies)
    const body = { code: code() }
    const both = await Promise.all([call.post(SECOND, body, { cookie }), call.post(SECOND, body, { cookie })])
    expect(both.map((r) => r.status).sort()).toEqual([200, 401])
  })

  it('takes each recovery code once and says how many are left', async () => {
    const { call, recoveryCodes, events } = await secondFactorAuth(await database())
    const cookie = jar((await call.post(SIGN_IN, owner)).cookies)
    const body = { recoveryCode: recoveryCodes[0]!.toLowerCase().replaceAll('-', ' ') }
    const both = await Promise.all([call.post(SECOND, body, { cookie }), call.post(SECOND, body, { cookie })])
    expect(both.map((r) => r.status).sort()).toEqual([200, 401])
    expect(both.find((r) => r.status === 200)!.body).toMatchObject({ status: 'signed_in', recoveryCodesLeft: 9 })
    expect(events.find((e) => e.action === 'auth.login_succeeded' && e.method === 'recovery_code')).toBeDefined()
    expect((await call.post(SECOND, body, { cookie })).status).toBe(401)
    expect((await call.post(SECOND, { recoveryCode: recoveryCodes[1] }, { cookie })).status).toBe(200)
  })

  it('counts wrong codes of both kinds, and still takes a right recovery code', async () => {
    const { call, code, recoveryCodes, events } = await secondFactorAuth(await database())
    const cookie = jar((await call.post(SIGN_IN, owner)).cookies)
    const wrong = { recoveryCode: 'AAAAA-AAAAA-AAAAA' }
    for (let i = 0; i < 5; i++) {
      expect((await call.post(SECOND, { code: '000000' }, { cookie })).status).toBe(401)
      expect((await call.post(SECOND, wrong, { cookie })).status).toBe(401)
    }
    expect(events.filter((e) => e.action === 'auth.mfa_failed')).toHaveLength(10)
    const stopped = await call.post(SECOND, { code: code() }, { cookie })
    expect(stopped).toMatchObject({ status: 429, body: { reason: 'too_many_attempts' } })
    expect(Number(stopped.headers['Retry-After'])).toBeGreaterThan(0)
    expect((await call.post(SECOND, wrong, { cookie })).status).toBe(429)
    expect((await call.post(SECOND, { recoveryCode: recoveryCodes[0] }, { cookie })).status).toBe(200)
  })

  it('does not start counting afresh for somebody who only knows the password', async () => {
    const { call, code } = await secondFactorAuth(await database())
    for (let i = 0; i < 10; i++) {
      const step = await call.post(SIGN_IN, owner)
      expect((await call.post(SECOND, { code: '000000' }, { cookie: jar(step.cookies) })).status).toBe(401)
    }
    const step = await call.post(SIGN_IN, owner)
    expect((await call.post(SECOND, { code: code() }, { cookie: jar(step.cookies) })).status).toBe(429)
  })

  it('keeps the browser of the owner out of the count of strangers', async () => {
    const { call, code, done } = await secondFactorAuth(await database())
    const known = jar(done.cookies.filter((c) => c.includes('known_browser')))
    for (let i = 0; i < 30; i++) {
      const remoteAddress = `198.51.100.${i}`
      const step = await call.post(SIGN_IN, owner, { remoteAddress })
      expect((await call.post(SECOND, { code: '000000' }, { cookie: jar(step.cookies), remoteAddress })).status).toBe(401)
    }
    const stranger = await call.post(SIGN_IN, owner, { remoteAddress: '192.0.2.1' })
    expect((await call.post(SECOND, { code: code() }, { cookie: jar(stranger.cookies), remoteAddress: '192.0.2.1' })).status).toBe(429)
    const mine = await call.post(SIGN_IN, owner, { cookie: known })
    expect((await call.post(SECOND, { code: code() }, { cookie: `${known}; ${jar(mine.cookies)}` })).status).toBe(200)
  })

  it('expires, and dies with the password it followed', async () => {
    const { call, clock, code, cookie } = await secondFactorAuth(await database())
    const late = jar((await call.post(SIGN_IN, owner)).cookies)
    clock.advance(16 * 60_000)
    expect((await call.post(SECOND, { code: code() }, { cookie: late })).body.reason).toBe('sign_in_expired')
    const stolen = jar((await call.post(SIGN_IN, owner)).cookies)
    await call.post(CHANGE, { currentPassword: PASSWORD, newPassword: NEW_PASSWORD }, { cookie })
    expect((await call.post(SECOND, { code: code() }, { cookie: stolen })).body.reason).toBe('sign_in_expired')
    for (const cookieless of ['', 'x=y']) {
      expect((await call.post(SECOND, { code: code() }, { cookie: cookieless })).body.reason).toBe('sign_in_expired')
    }
  })

  it('tells nobody without the right password that the account has a second factor', async () => {
    const { auth, call } = await secondFactorAuth(await database())
    await auth.createAdmin({ username: 'second', password: PASSWORD })
    const replies = []
    for (const login of ['owner.one', 'second', 'nobody']) replies.push(await call.post(SIGN_IN, { login, password: 'wrong wrong wrong' }))
    for (const reply of replies) expect(reply).toEqual(replies[0])
  })

  it('refuses http and other sites', async () => {
    const { call, code } = await secondFactorAuth(await database())
    const cookie = jar((await call.post(SIGN_IN, owner)).cookies)
    for (const headers of [{ origin: 'http://stamp.example.com' }, { 'sec-fetch-site': 'cross-site' }] as Record<string, string>[]) {
      expect((await call.post(SECOND, { code: code() }, { cookie, headers })).status).toBe(403)
    }
  })

  it('hides the step cookie from scripts and other sites', async () => {
    const { call } = await secondFactorAuth(await database())
    const [line, ...rest] = (await call.post(SIGN_IN, owner)).cookies
    expect(rest).toEqual([])
    expect(line).toMatch(/^__Secure-mintage-stamp\.sign_in_step=[^;]+; Max-Age=900; Path=\/api\/auth; HttpOnly; SameSite=Strict; Secure$/)
  })
})

describe('a server that requires a second factor', () => {
  const required = { ...SETUP, signInPolicy: 'password_and_second_factor' }

  it('offers the choice only when the service has the screens for it', async () => {
    const plain = await startAuth(await database())
    expect((await plain.auth.publicConfig()).auth).toMatchObject({ setup: { signInPolicies: ['password'] }, secondFactors: [] })
    const refused = await plain.call.post('/api/auth/setup', { key: plain.key(), ...required })
    expect(refused.body.errors).toMatchObject([{ path: 'signInPolicy' }])
    expect((await plain.call.post(TOTP_SETUP)).status).toBe(404)
    const ready = await startAuth(await database(), { secondFactor: SECOND_FACTOR })
    expect((await ready.auth.publicConfig()).auth).toMatchObject({
      setup: { signInPolicies: ['password', 'password_and_second_factor'] },
      secondFactors: ['totp', 'passkey'],
    })
  })

  it('lets a person who has none do one thing: add one', async () => {
    const db = await database()
    const clock = authenticatorClock()
    const { auth, call, key, events } = await startAuth(db, { secondFactor: SECOND_FACTOR })
    const made = await call.post('/api/auth/setup', { key: key(), ...required })
    expectNotSignedIn(made)
    expect(made.body).toEqual({ status: 'second_factor_setup_required', methods: ['totp', 'passkey'] })
    expect(await sessionCount(db)).toBe(0)
    // 다시 와서 비밀번호로 로그인해도 같은 자리다.
    const back = await call.post(SIGN_IN, owner)
    expectNotSignedIn(back)
    expect(back.body).toEqual(made.body)
    const cookie = jar(back.cookies)
    expect((await auth.authenticate({ method: 'GET', path: '/api/v1/things', headers: { cookie } })).value).toBeNull()
    for (const path of [SESSION, SECURITY]) expect((await call.get(path, { cookie })).status, path).toBe(401)
    for (const path of [CHANGE, CODES, TOTP_REMOVE, CONFIRM, '/api/auth/passkeys/remove']) {
      expect(
        (await call.post(path, { currentPassword: PASSWORD, newPassword: NEW_PASSWORD, password: PASSWORD }, { cookie })).status,
        path,
      ).toBe(401)
    }
    expect((await call.post(SECOND, { code: '123456' }, { cookie })).status).toBe(401)

    const { secret, state } = (await call.post(TOTP_SETUP, {}, { cookie })).body
    const done = await call.post(TOTP, { state, code: clock.next(secret) }, { cookie })
    expect(done.body).toMatchObject({ status: 'signed_in', user: { username: 'owner.one' } })
    expect(done.body.recoveryCodes).toHaveLength(10)
    expect((await call.get(SESSION, { cookie: jar(done.cookies) })).status).toBe(200)
    expect(events.map((e) => e.action).slice(-2)).toEqual(['auth.mfa_enrolled', 'auth.login_succeeded'])
  })

  it('does not let the password replace a second factor that is already there', async () => {
    const db = await database()
    const clock = authenticatorClock()
    const { call, key } = await startAuth(db, { secondFactor: SECOND_FACTOR })
    const cookie = jar((await call.post('/api/auth/setup', { key: key(), ...required })).cookies)
    const mine = (await call.post(TOTP_SETUP, {}, { cookie })).body
    const thief = (await call.post(TOTP_SETUP, {}, { cookie })).body
    expect((await call.post(TOTP, { state: mine.state, code: clock.next(mine.secret) }, { cookie })).status).toBe(200)
    // 비밀번호를 아는 남이 등록 화면을 먼저 열어 두었어도 늦었다.
    expect((await call.post(TOTP, { state: thief.state, code: clock.next(thief.secret) }, { cookie })).status).toBe(401)
    const later = jar((await call.post(SIGN_IN, owner)).cookies)
    for (const path of [TOTP_SETUP, '/api/auth/passkeys/options'])
      expect((await call.post(path, {}, { cookie: later })).status, path).toBe(401)
  })

  it('gives the place to one of two people who add one at the same moment', async () => {
    const clock = authenticatorClock()
    const { call, key } = await startAuth(await database(), { secondFactor: SECOND_FACTOR })
    const cookie = jar((await call.post('/api/auth/setup', { key: key(), ...required })).cookies)
    const [a, b] = [(await call.post(TOTP_SETUP, {}, { cookie })).body, (await call.post(TOTP_SETUP, {}, { cookie })).body]
    clock.advance(30_000)
    const codes = [a, b].map((s) => ({ state: s.state, code: clockless(clock, s.secret) }))
    const both = await Promise.all(codes.map((body) => call.post(TOTP, body, { cookie })))
    expect(both.map((r) => r.status).sort()).toEqual([200, 401])
  })

  it('keeps the last one', async () => {
    const clock = authenticatorClock()
    const { call, key } = await startAuth(await database(), { secondFactor: SECOND_FACTOR })
    const step = jar((await call.post('/api/auth/setup', { key: key(), ...required })).cookies)
    const { secret, state } = (await call.post(TOTP_SETUP, {}, { cookie: step })).body
    const cookie = jar((await call.post(TOTP, { state, code: clock.next(secret) }, { cookie: step })).cookies)
    expect(await call.post(TOTP_REMOVE, {}, { cookie })).toMatchObject({ status: 409, body: { reason: 'last_second_factor' } })
    expectNotSignedIn(await call.post(SIGN_IN, owner))
  })

  it('asks for it from the very first request after a restart', async () => {
    const db = await database()
    await completedAuth(db, { secondFactor: SECOND_FACTOR })
    await db.owner.pool.query(`UPDATE core.instance SET sign_in_policy = 'password_and_second_factor'`)
    const reply = await client(silentAuth(db, { secondFactor: SECOND_FACTOR })).post(SIGN_IN, owner)
    expectNotSignedIn(reply)
    expect(reply.body.status).toBe('second_factor_setup_required')
  })

  it('does not accept a session from before, or an old cookie, for a person who has none', async () => {
    const db = await database()
    const { call, cookie, done } = await completedAuth(db, { secondFactor: SECOND_FACTOR })
    expect((await call.get(SESSION, { cookie })).status).toBe(200)
    await db.owner.pool.query(`UPDATE core.instance SET sign_in_policy = 'password_and_second_factor'`)
    const sessions = { find: async () => done.body.user.id, revoke: async () => [], revokeAll: async () => undefined }
    const restarted = await startAuth(db, { secondFactor: SECOND_FACTOR, previous: { ...fast, sessions } })
    expect((await restarted.call.get(SESSION, { cookie })).status).toBe(401)
    expect((await restarted.call.get(SESSION, { cookie: 'old_session=abc' })).status).toBe(401)
  })
})

/** 시계를 밀지 않고 지금의 코드를 낸다. */
const clockless = (clock: ReturnType<typeof authenticatorClock>, secret: string) => {
  clock.advance(-30_000)
  return clock.next(secret)
}

describe('changing second factors', () => {
  const sensitive: [string, unknown][] = [
    [TOTP_SETUP, {}],
    [TOTP_REMOVE, {}],
    [CODES, {}],
    ['/api/auth/passkeys/options', {}],
    ['/api/auth/passkeys/remove', { id: '00000000-0000-7000-8000-000000000001' }],
  ]

  it('asks again ten minutes after the sign-in', async () => {
    const { call, clock, cookie, code } = await secondFactorAuth(await database())
    clock.advance(11 * 60_000)
    for (const [path, body] of sensitive) {
      expect((await call.post(path, body, { cookie })).body, path).toMatchObject({
        code: 'permission_denied',
        reason: 'confirmation_required',
      })
    }
    expect((await call.get(SECURITY, { cookie })).status).toBe(200)

    expect((await call.post(CONFIRM, { password: 'wrong wrong wrong', code: code() }, { cookie })).body.reason).toBe('invalid_credentials')
    expect((await call.post(CONFIRM, { password: PASSWORD }, { cookie })).body.errors).toMatchObject([{ path: 'code', code: 'required' }])
    expect((await call.post(CONFIRM, { password: PASSWORD, code: '000000' }, { cookie })).body.reason).toBe('second_factor_invalid')
    expect((await call.post(CODES, {}, { cookie })).status).toBe(403)
    expect((await call.post(CONFIRM, { password: PASSWORD, code: code() }, { cookie })).status).toBe(204)
    expect((await call.post(CODES, {}, { cookie })).status).toBe(200)
  })

  it('counts wrong answers there too', async () => {
    const { call, cookie, code } = await secondFactorAuth(await database())
    for (let i = 0; i < 10; i++) await call.post(CONFIRM, { password: PASSWORD, code: '000000' }, { cookie })
    expect((await call.post(CONFIRM, { password: PASSWORD, code: code() }, { cookie })).status).toBe(429)
  })

  it('does not count an answer that could not be checked', async () => {
    let broken = false
    const password = {
      ...fast.password,
      verify: async (h: string, p: string) => (broken ? Promise.reject(new Error('down')) : fast.password.verify(h, p)),
    }
    const { call, cookie } = await completedAuth(await database(), { secondFactor: SECOND_FACTOR, previous: { password } })
    broken = true
    for (let i = 0; i < 12; i++) await expect(call.post(CONFIRM, { password: PASSWORD }, { cookie })).rejects.toThrow('down')
    broken = false
    expect((await call.post(CONFIRM, { password: PASSWORD }, { cookie })).status).toBe(204)
  })

  it('asks for the password only when there is no second factor yet', async () => {
    const clock = authenticatorClock()
    const { call, cookie } = await completedAuth(await database(), { secondFactor: SECOND_FACTOR })
    clock.advance(11 * 60_000)
    expect((await call.post(TOTP_SETUP, {}, { cookie })).status).toBe(403)
    expect((await call.post(CONFIRM, { password: PASSWORD }, { cookie })).status).toBe(204)
    expect((await call.post(TOTP_SETUP, {}, { cookie })).status).toBe(200)
  })

  it('does not trust a session that came from an old cookie', async () => {
    const db = await database()
    let old: string | null = null
    const sessions = { find: async () => old, revoke: async () => [], revokeAll: async () => undefined }
    const { call, done } = await completedAuth(db, { secondFactor: SECOND_FACTOR, previous: { ...fast, sessions } })
    old = done.body.user.id
    const adopted = jar((await call.get(SESSION, { cookie: 'old_session=abc' })).cookies)
    expect((await call.post(TOTP_SETUP, {}, { cookie: adopted })).body.reason).toBe('confirmation_required')
  })

  it('replaces the recovery codes', async () => {
    const { call, cookie, recoveryCodes } = await secondFactorAuth(await database())
    const fresh = (await call.post(CODES, {}, { cookie })).body.recoveryCodes as string[]
    expect(fresh).toHaveLength(10)
    const step = jar((await call.post(SIGN_IN, owner)).cookies)
    expect((await call.post(SECOND, { recoveryCode: recoveryCodes[0] }, { cookie: step })).status).toBe(401)
    expect((await call.post(SECOND, { recoveryCode: fresh[0] }, { cookie: step })).status).toBe(200)
  })

  it('has no recovery codes to give to an account without a second factor', async () => {
    const { call, cookie } = await completedAuth(await database(), { secondFactor: SECOND_FACTOR })
    expect(await call.post(CODES, {}, { cookie })).toMatchObject({ status: 409, body: { reason: 'second_factor_off' } })
  })

  it('moves to another phone, keeps the recovery codes and ends the other sessions', async () => {
    const { call, clock, cookie, secret, recoveryCodes, code } = await secondFactorAuth(await database())
    const step = jar((await call.post(SIGN_IN, owner)).cookies)
    const other = jar((await call.post(SECOND, { code: code() }, { cookie: step })).cookies)
    const next = (await call.post(TOTP_SETUP, {}, { cookie })).body
    const moved = await call.post(TOTP, { state: next.state, code: clock.next(next.secret) }, { cookie })
    expect(moved.body.recoveryCodes).toBeNull()
    expect((await call.get(SESSION, { cookie: other })).status).toBe(401)
    const again = jar((await call.post(SIGN_IN, owner)).cookies)
    expect((await call.post(SECOND, { code: clock.next(secret) }, { cookie: again })).status).toBe(401)
    expect((await call.post(SECOND, { code: clock.next(next.secret) }, { cookie: again })).status).toBe(200)
    expect((await call.post(SECOND, { recoveryCode: recoveryCodes[0] }, { cookie: again })).status).toBe(200)
  })

  it('does not let somebody who was in the second step add their own after it is turned off', async () => {
    const { call, cookie } = await secondFactorAuth(await database())
    const step = jar((await call.post(SIGN_IN, owner)).cookies)
    expect((await call.post(TOTP_REMOVE, {}, { cookie })).status).toBe(204)
    expect((await call.post(TOTP_SETUP, {}, { cookie: step })).status).toBe(401)
  })

  it('goes back to the password alone when it is turned off', async () => {
    const db = await database()
    const { call, cookie, recoveryCodes, events } = await secondFactorAuth(db)
    expect((await call.post(TOTP_REMOVE, {}, { cookie })).status).toBe(204)
    expect(events.at(-1)).toMatchObject({ action: 'auth.mfa_removed' })
    expect((await call.get(SESSION, { cookie })).status).toBe(200)
    expect((await call.post(SIGN_IN, owner)).body.status).toBe('signed_in')
    const { rows } = await db.pool.query('SELECT password FROM core.account')
    expect(rows[0].password).toMatch(/^fast:/)
    for (const table of ['totp', 'recovery_code']) expect((await db.pool.query(`SELECT FROM core.${table}`)).rowCount, table).toBe(0)
    expect(recoveryCodes).toHaveLength(10)
  })
})

describe('admin reset-link --reset-2fa', () => {
  it('drops the second factor only when the link is used', async () => {
    const db = await database()
    const { auth, call, events } = await secondFactorAuth(db)
    const { key } = await auth.createRecoveryLink('owner.one', { resetSecondFactor: true })
    // 링크를 만든 것만으로 계정이 약해지면 안 된다.
    expectNotSignedIn(await call.post(SIGN_IN, owner))
    expect((await call.post('/api/auth/recover/check', { key })).body).toMatchObject({ username: 'owner.one', resetsSecondFactor: true })
    expect((await call.post(RECOVER, { key, password: NEW_PASSWORD })).status).toBe(204)
    expect(events.at(-1)).toMatchObject({ action: 'auth.account_recovered', secondFactorReset: true })
    expect((await call.post(SIGN_IN, { ...owner, password: NEW_PASSWORD })).body.status).toBe('signed_in')
    for (const table of ['totp', 'recovery_code', 'passkey'])
      expect((await db.pool.query(`SELECT FROM core.${table}`)).rowCount, table).toBe(0)
  })

  it('is taken back by a newer link without it', async () => {
    const { auth, call } = await secondFactorAuth(await database())
    await auth.createRecoveryLink('owner.one', { resetSecondFactor: true })
    const { key } = await auth.createRecoveryLink('owner.one')
    await call.post(RECOVER, { key, password: NEW_PASSWORD })
    expectNotSignedIn(await call.post(SIGN_IN, { ...owner, password: NEW_PASSWORD }))
  })
})
