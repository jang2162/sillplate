import { startPostgres } from '@sillplate/testing'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { SoftwarePasskey } from './authenticator.ts'
import type { Tampering } from './authenticator.ts'
import {
  authenticatorClock,
  completedAuth,
  jar,
  PASSWORD,
  PUBLIC_URL,
  rolesDatabase,
  SECOND_FACTOR,
  secondFactorAuth,
  SETUP,
  startAuth,
} from './helpers.ts'
import type { CallOptions, Reply, TestAuth, TestDb } from './helpers.ts'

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
const PASSKEY_OPTIONS = '/api/auth/passkeys/sign-in/options'
const PASSKEY_SIGN_IN = '/api/auth/passkeys/sign-in'
const ADD_OPTIONS = '/api/auth/passkeys/options'
const ADD = '/api/auth/passkeys'
const REMOVE = '/api/auth/passkeys/remove'
const SECURITY = '/api/auth/security'
const SESSION = '/api/auth/session'
const CONFIRM = '/api/auth/confirm'
const owner = { login: 'owner.one', password: PASSWORD }
const required = { ...SETUP, signInPolicy: 'password_and_second_factor' }

type Call = TestAuth['call']

async function add(
  call: Call,
  cookie: string,
  key = new SoftwarePasskey(PUBLIC_URL),
  t?: Tampering,
): Promise<{ key: SoftwarePasskey; reply: Reply }> {
  const { options, state } = (await call.post(ADD_OPTIONS, {}, { cookie })).body
  return { key, reply: await call.post(ADD, { state, response: key.register(options, t), name: 'MacBook' }, { cookie }) }
}

async function signIn(call: Call, key: SoftwarePasskey, t?: Tampering, opts?: CallOptions): Promise<Reply> {
  const { options, state } = (await call.post(PASSKEY_OPTIONS, {}, opts)).body
  return call.post(PASSKEY_SIGN_IN, { state, response: key.signIn(options, t) }, opts)
}

const idOf = async (call: Call, cookie: string, at = 0) => (await call.get(SECURITY, { cookie })).body.passkeys[at].id as string

describe('a passkey', () => {
  it('is added by a signed-in person and then opens the account by itself', async () => {
    const db = await database()
    const { auth, call, cookie, events } = await completedAuth(db, { secondFactor: SECOND_FACTOR })
    expect((await auth.publicConfig()).auth.methods).toEqual(['password'])
    const { options } = (await call.post(ADD_OPTIONS, {}, { cookie })).body
    expect(options).toMatchObject({
      rp: { id: 'stamp.example.com', name: 'mintage-stamp' },
      user: { name: 'owner.one' },
      attestation: 'none',
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    })
    const { key, reply } = await add(call, cookie)
    // 비밀번호만 쓰는 서버에서는 편한 로그인일 뿐이다. 2단계 인증이 켜지지 않고 비밀번호로도 계속 들어온다.
    expect(reply).toMatchObject({ status: 200, body: { status: 'signed_in', recoveryCodes: null } })
    expect((await call.post(SIGN_IN, owner)).body.status).toBe('signed_in')
    expect(events.at(-2)).toMatchObject({ action: 'auth.passkey_added', user: { username: 'owner.one' } })
    expect((await auth.publicConfig()).auth.methods).toEqual(['password', 'passkey'])

    const done = await signIn(call, key, {}, { headers: { 'user-agent': 'Test Browser' } })
    expect(done).toMatchObject({ status: 200, body: { status: 'signed_in', user: { username: 'owner.one', role: 'admin' } } })
    expect(events.at(-1)).toMatchObject({ action: 'auth.login_succeeded', method: 'passkey' })
    expect((await call.get(SESSION, { cookie: jar(done.cookies) })).status).toBe(200)
    const { passkeys } = (await call.get(SECURITY, { cookie })).body
    expect(passkeys).toMatchObject([{ name: 'MacBook' }])
    expect(passkeys[0].lastUsedAt).toBeInstanceOf(Date)
    expect(JSON.stringify(passkeys)).not.toContain(key.id.toString('base64url'))
  })

  it('asks for the same answer whether or not anybody has one', async () => {
    const { call } = await completedAuth(await database(), { secondFactor: SECOND_FACTOR })
    const { options } = (await call.post(PASSKEY_OPTIONS)).body
    expect(options).toMatchObject({ rpId: 'stamp.example.com', userVerification: 'required' })
    expect(options.allowCredentials ?? []).toEqual([])
    const reply = await signIn(call, new SoftwarePasskey(PUBLIC_URL))
    expect(reply).toMatchObject({ status: 401, cookies: [], body: { reason: 'passkey_invalid' } })
  })

  it.each<[string, Tampering]>([
    ['made on another site', { origin: 'https://stamp.example.com.evil.test' }],
    ['made on http', { origin: 'http://stamp.example.com' }],
    ['made for another host', { rpId: 'evil.test' }],
    ['made without a fingerprint, face or PIN', { verified: false }],
    ['that names another person', { userHandle: '00000000-0000-7000-8000-000000000009' }],
  ])('is refused with a signature %s', async (_name, tampering) => {
    const { call, cookie } = await completedAuth(await database(), { secondFactor: SECOND_FACTOR })
    const { key } = await add(call, cookie)
    expect(await signIn(call, key, tampering)).toMatchObject({ status: 401, cookies: [], body: { reason: 'passkey_invalid' } })
    expect((await signIn(call, key)).status).toBe(200)
  })

  it.each<[string, Tampering]>([
    ['made on another site', { origin: 'https://evil.test' }],
    ['made without a fingerprint, face or PIN', { verified: false }],
  ])('is not added from a registration %s', async (_name, tampering) => {
    const { call, cookie } = await completedAuth(await database(), { secondFactor: SECOND_FACTOR })
    expect((await add(call, cookie, undefined, tampering)).reply).toMatchObject({ status: 401, body: { reason: 'passkey_invalid' } })
    expect((await call.get(SECURITY, { cookie })).body.passkeys).toEqual([])
  })

  it('accepts each signature once, even when it has no counter', async () => {
    const { call, cookie } = await completedAuth(await database(), { secondFactor: SECOND_FACTOR })
    const { key } = await add(call, cookie)
    const { options, state } = (await call.post(PASSKEY_OPTIONS)).body
    const body = { state, response: key.signIn(options, { counter: 0 }) }
    const both = await Promise.all([call.post(PASSKEY_SIGN_IN, body), call.post(PASSKEY_SIGN_IN, body)])
    expect(both.map((r) => r.status).sort()).toEqual([200, 401])
    expect((await call.post(PASSKEY_SIGN_IN, body)).status).toBe(401)
  })

  it('notices a copied key by its counter', async () => {
    const { call, cookie } = await completedAuth(await database(), { secondFactor: SECOND_FACTOR })
    const { key } = await add(call, cookie)
    expect((await signIn(call, key, { counter: 7 })).status).toBe(200)
    expect((await signIn(call, key, { counter: 7 })).status).toBe(401)
    expect((await signIn(call, key, { counter: 8 })).status).toBe(200)
  })

  it('needs a challenge of this server, of this kind and not older than five minutes', async () => {
    const clock = authenticatorClock()
    const { call, cookie } = await completedAuth(await database(), { secondFactor: SECOND_FACTOR })
    const { key } = await add(call, cookie)
    const adding = (await call.post(ADD_OPTIONS, {}, { cookie })).body
    const signing = (await call.post(PASSKEY_OPTIONS)).body
    for (const state of ['', 'x.y', adding.state]) {
      expect((await call.post(PASSKEY_SIGN_IN, { state, response: key.signIn(signing.options) })).body.reason).toBe('setup_expired')
    }
    // 다른 challenge에 한 서명은 받지 않는다.
    const mixed = { state: signing.state, response: key.signIn({ ...signing.options, challenge: adding.options.challenge }) }
    expect((await call.post(PASSKEY_SIGN_IN, mixed)).body.reason).toBe('passkey_invalid')
    clock.advance(6 * 60_000)
    expect((await call.post(PASSKEY_SIGN_IN, { state: signing.state, response: key.signIn(signing.options) })).body.reason).toBe(
      'setup_expired',
    )
  })

  it('belongs to one account, and only its owner removes it', async () => {
    const { auth, call, cookie } = await completedAuth(await database(), { secondFactor: SECOND_FACTOR })
    await auth.createAdmin({ username: 'second', password: PASSWORD })
    const second = jar((await call.post(SIGN_IN, { login: 'second', password: PASSWORD })).cookies)
    const { key } = await add(call, cookie)
    expect((await add(call, second, key)).reply).toMatchObject({ status: 409, body: { reason: 'passkey_taken' } })
    const id = await idOf(call, cookie)
    expect((await call.post(REMOVE, { id }, { cookie: second })).status).toBe(404)
    expect((await call.post(REMOVE, { id: 'x' }, { cookie })).status).toBe(400)
    const started = jar((await signIn(call, key)).cookies)
    expect((await call.get(SESSION, { cookie: started })).status).toBe(200)
    expect((await call.post(REMOVE, { id }, { cookie })).status).toBe(204)
    // 잃어버린 기기일 수 있다. 그 기기에서 로그인한 세션도 끊는다.
    expect((await call.get(SESSION, { cookie: started })).status).toBe(401)
    expect((await call.get(SESSION, { cookie })).status).toBe(200)
    expect((await signIn(call, key)).status).toBe(401)
  })

  it('does not let a registration started by one person finish in the session of another', async () => {
    const { auth, call, cookie } = await completedAuth(await database(), { secondFactor: SECOND_FACTOR })
    await auth.createAdmin({ username: 'second', password: PASSWORD })
    const second = jar((await call.post(SIGN_IN, { login: 'second', password: PASSWORD })).cookies)
    const { options, state } = (await call.post(ADD_OPTIONS, {}, { cookie })).body
    const body = { state, response: new SoftwarePasskey(PUBLIC_URL).register(options), name: 'x' }
    expect((await call.post(ADD, body, { cookie: second })).body.reason).toBe('setup_expired')
  })

  it('refuses http and other sites', async () => {
    const { call, cookie } = await completedAuth(await database(), { secondFactor: SECOND_FACTOR })
    const { key } = await add(call, cookie)
    for (const headers of [{ origin: 'http://stamp.example.com' }, { 'sec-fetch-site': 'cross-site' }] as Record<string, string>[]) {
      expect((await call.post(PASSKEY_OPTIONS, {}, { headers })).status).toBe(403)
      const { options, state } = (await call.post(PASSKEY_OPTIONS)).body
      expect((await call.post(PASSKEY_SIGN_IN, { state, response: key.signIn(options) }, { headers })).status).toBe(403)
    }
  })

  it.each([
    ['http://stamp.example.com', false],
    ['https://192.168.0.10', false],
    ['https://[fd00::1]', false],
    ['http://localhost:3000', true],
    ['https://stamp.example.com', true],
  ])('on %s: %s', async (PUBLIC_URL, usable) => {
    const { auth } = await startAuth(await database(), { secondFactor: SECOND_FACTOR }, { PUBLIC_URL })
    expect((await auth.publicConfig()).auth.secondFactors).toEqual(usable ? ['totp', 'passkey'] : ['totp'])
  })

  it('stops working when the address of the server changes, and the log says so', async () => {
    const db = await database()
    const { call, cookie } = await completedAuth(db, { secondFactor: SECOND_FACTOR })
    await add(call, cookie)
    const moved = await startAuth(db, { secondFactor: SECOND_FACTOR }, { PUBLIC_URL: 'https://new.example.com' })
    expect(moved.warnings.join('\n')).toContain('PUBLIC_URL')
    expect((await moved.auth.publicConfig()).auth.methods).toEqual(['password'])
  })
})

describe('a passkey together with the password', () => {
  it('passes the second step on its own, next to the authenticator app', async () => {
    const { call, cookie } = await secondFactorAuth(await database())
    const { key, reply } = await add(call, cookie)
    expect(reply.body.recoveryCodes).toBeNull()
    expect((await call.post(SIGN_IN, owner)).body).toEqual({
      status: 'second_factor_required',
      methods: ['totp', 'recovery_code', 'passkey'],
    })
    const done = await signIn(call, key)
    expect((await call.get(SESSION, { cookie: jar(done.cookies) })).status).toBe(200)
  })

  it('enrols a person on a server that requires a second factor', async () => {
    const { call, key: setupKey } = await startAuth(await database(), { secondFactor: SECOND_FACTOR })
    const step = jar((await call.post('/api/auth/setup', { key: setupKey(), ...required })).cookies)
    const { key, reply } = await add(call, step)
    expect(reply.body).toMatchObject({ status: 'signed_in', user: { username: 'owner.one' } })
    expect(reply.body.recoveryCodes).toHaveLength(10)
    const cookie = jar(reply.cookies)
    expect((await call.get(SESSION, { cookie })).status).toBe(200)

    // 이제 비밀번호만으로는 열리지 않고, 비밀번호로 다른 패스키를 더할 수도 없다.
    const again = await call.post(SIGN_IN, owner)
    expect(again.body).toEqual({ status: 'second_factor_required', methods: ['recovery_code', 'passkey'] })
    expect((await call.post(ADD_OPTIONS, {}, { cookie: jar(again.cookies) })).status).toBe(401)
    expect((await signIn(call, key)).body.status).toBe('signed_in')
    const recovered = await call.post(SECOND, { recoveryCode: reply.body.recoveryCodes[0] }, { cookie: jar(again.cookies) })
    expect(recovered.body.status).toBe('signed_in')

    // 마지막 수단은 뺄 수 없다. 하나를 더하면 뺄 수 있다.
    const id = await idOf(call, cookie)
    expect(await call.post(REMOVE, { id }, { cookie })).toMatchObject({ status: 409, body: { reason: 'last_second_factor' } })
    expect((await add(call, cookie)).reply.body.recoveryCodes).toBeNull()
    expect((await call.post(REMOVE, { id }, { cookie })).status).toBe(204)
    expect((await call.post(SIGN_IN, owner)).body.status).toBe('second_factor_required')
  })

  it('does not ask for a new second factor when the passkey belongs to an old address', async () => {
    const db = await database()
    const { call, key: setupKey } = await startAuth(db, { secondFactor: SECOND_FACTOR })
    const step = jar((await call.post('/api/auth/setup', { key: setupKey(), ...required })).cookies)
    const { reply } = await add(call, step)
    const moved = await startAuth(db, { secondFactor: SECOND_FACTOR }, { PUBLIC_URL: 'https://new.example.com' })
    const at = { headers: { origin: 'https://new.example.com', host: 'new.example.com' } }
    const again = await moved.call.post(SIGN_IN, owner, at)
    // 비밀번호만으로 새로 등록할 수 있으면 그것이 비밀번호만으로 들어오는 길이 된다.
    expect(again.body).toEqual({ status: 'second_factor_required', methods: ['recovery_code'] })
    const cookie = jar(again.cookies)
    expect((await moved.call.post(ADD_OPTIONS, {}, { ...at, cookie })).status).toBe(401)
    const entered = await moved.call.post(SECOND, { recoveryCode: reply.body.recoveryCodes[0] }, { ...at, cookie })
    const inside = jar(entered.cookies)
    expect((await moved.call.post(ADD_OPTIONS, {}, { ...at, cookie: inside })).status).toBe(200)
  })

  it('confirms who somebody is, but only with their own', async () => {
    const clock = authenticatorClock()
    const { auth, call, cookie } = await completedAuth(await database(), { secondFactor: SECOND_FACTOR })
    await auth.createAdmin({ username: 'second', password: PASSWORD })
    const second = jar((await call.post(SIGN_IN, { login: 'second', password: PASSWORD })).cookies)
    const mine = (await add(call, cookie)).key
    const theirs = (await add(call, second)).key
    clock.advance(11 * 60_000)
    expect((await call.post(ADD_OPTIONS, {}, { cookie })).body.reason).toBe('confirmation_required')
    const proof = async (key: SoftwarePasskey) => {
      const { options, state } = (await call.post(PASSKEY_OPTIONS)).body
      return { passkey: { state, response: key.signIn(options) } }
    }
    expect((await call.post(CONFIRM, await proof(theirs), { cookie })).body.reason).toBe('passkey_invalid')
    expect((await call.post(ADD_OPTIONS, {}, { cookie })).status).toBe(403)
    expect((await call.post(CONFIRM, await proof(mine), { cookie })).status).toBe(204)
    expect((await call.post(ADD_OPTIONS, {}, { cookie })).status).toBe(200)
  })

  it('stays away after admin reset-link --reset-2fa', async () => {
    const { auth, call, cookie } = await secondFactorAuth(await database())
    const { key } = await add(call, cookie)
    const link = await auth.createRecoveryLink('owner.one', { resetSecondFactor: true })
    await call.post('/api/auth/recover', { key: link.key, password: 'another long passphrase 42' })
    expect((await signIn(call, key)).status).toBe(401)
  })
})
