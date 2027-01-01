import { startPostgres } from '@sillplate/testing'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { SoftwarePasskey } from './authenticator.ts'
import {
  authenticatorClock,
  completedAuth,
  jar,
  PASSWORD,
  PUBLIC_URL,
  rolesDatabase,
  SECOND_FACTOR,
  secondFactorAuth,
  startAuth,
} from './helpers.ts'
import type { Reply, TestAuth, TestDb } from './helpers.ts'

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
const SECURITY = '/api/auth/security'
const CODES = '/api/auth/recovery-codes'
const REQUIRED = 'password_and_second_factor'
const owner = { login: 'owner.one', password: PASSWORD }
const offered = { secondFactor: SECOND_FACTOR }

type Call = TestAuth['call']

async function addPasskey(call: Call, cookie: string) {
  const key = new SoftwarePasskey(PUBLIC_URL)
  const { options, state } = (await call.post('/api/auth/passkeys/options', {}, { cookie })).body
  const reply = await call.post('/api/auth/passkeys', { state, response: key.register(options), name: 'MacBook' }, { cookie })
  return { key, reply }
}

async function passkeySignIn(call: Call, key: SoftwarePasskey) {
  const { options, state } = (await call.post('/api/auth/passkeys/sign-in/options')).body
  return call.post('/api/auth/passkeys/sign-in', { state, response: key.signIn(options) })
}

const signedInBy = async (call: Call, login = owner) => jar((await call.post(SIGN_IN, login)).cookies)
const userRow = async (db: TestDb, username = 'owner.one') =>
  (
    await db.owner.pool.query(
      `SELECT u.second_factor, a.password FROM core."user" u JOIN core.account a ON a.user_id = u.id WHERE u.username = $1`,
      [username],
    )
  ).rows[0]
const idsOf = async (call: Call, cookie: string) => (await call.get(SECURITY, { cookie })).body.passkeys.map((k: { id: string }) => k.id)

describe('requiring a second factor after the first setup', () => {
  it('tells which accounts are left without one', async () => {
    const { auth, events } = await completedAuth(await database(), offered)
    await auth.createAdmin({ username: 'second', password: PASSWORD })
    const accounts = [
      { username: 'owner.one', secondFactor: false, recoveryCodes: 0 },
      { username: 'second', secondFactor: false, recoveryCodes: 0 },
    ]
    expect(await auth.signInPolicy()).toEqual({ policy: 'password', accounts })
    expect(await auth.setSignInPolicy(REQUIRED)).toEqual({ policy: REQUIRED, changed: true, accounts })
    expect(events.at(-1)).toMatchObject({
      action: 'auth.sign_in_policy_changed',
      user: null,
      signInPolicy: { before: 'password', after: REQUIRED },
    })
    const count = events.length
    expect(await auth.setSignInPolicy(REQUIRED)).toMatchObject({ changed: false })
    expect(events).toHaveLength(count)
  })

  it('is refused where nobody could add one, and before the first setup', async () => {
    const plain = await completedAuth(await database())
    await expect(plain.auth.setSignInPolicy(REQUIRED)).rejects.toThrow('2단계 인증을 등록하는 화면이 없')
    expect(await plain.auth.signInPolicy()).toMatchObject({ policy: 'password' })
    const fresh = await startAuth(await database(), offered)
    await expect(fresh.auth.setSignInPolicy(REQUIRED)).rejects.toThrow('초기 설정')
    await expect(fresh.auth.signInPolicy()).rejects.toThrow('초기 설정')
    const cloud = await startAuth(await database(), offered, { DEPLOYMENT_MODE: 'cloud' })
    await expect(cloud.auth.setSignInPolicy(REQUIRED)).rejects.toThrow('cloud')
  })

  it('reaches every running server at once: no session without it, no sign-in without it', async () => {
    const db = await database()
    const a = await completedAuth(db, offered)
    const b = await startAuth(db, offered)
    const sessions = [a.cookie, await signedInBy(b.call)]
    for (const cookie of sessions) for (const { call } of [a, b]) expect((await call.get(SESSION, { cookie })).status).toBe(200)

    const command = await startAuth(db, offered)
    await command.auth.setSignInPolicy(REQUIRED)
    for (const cookie of sessions) for (const { call } of [a, b]) expect((await call.get(SESSION, { cookie })).status).toBe(401)
    for (const { call } of [a, b]) {
      const reply = await call.post(SIGN_IN, owner)
      expect(reply.body).toEqual({ status: 'second_factor_setup_required', methods: ['totp', 'passkey'] })
      // 같은 서버가 아니어도 이어서 등록할 수 있다.
      const other = call === a.call ? b.call : a.call
      expect((await other.post('/api/auth/totp/setup', {}, { cookie: jar(reply.cookies) })).status).toBe(200)
    }
  })

  it('catches within ten seconds a session that a slow sign-in makes after the change', async () => {
    const db = await database()
    const clock = authenticatorClock()
    const { auth, call, cookie } = await completedAuth(db, offered)
    expect((await call.get(SESSION, { cookie })).status).toBe(200)
    await db.owner.pool.query('CREATE TABLE public.late AS SELECT * FROM core.session')
    await (await startAuth(db, offered)).auth.setSignInPolicy(REQUIRED)
    await db.owner.pool.query('INSERT INTO core.session SELECT * FROM public.late')
    clock.advance(10_000)
    expect((await call.get(SESSION, { cookie })).status).toBe(401)
    expect((await auth.authenticate({ method: 'GET', path: '/api/v1/things', headers: { cookie } })).value).toBeNull()
  })

  it('does not let an old cookie in on a server that has not noticed yet', async () => {
    const db = await database()
    let old: string | null = null
    const sessions = { find: async () => old, revoke: async () => [], revokeAll: async () => undefined }
    const { call, done, cookie } = await completedAuth(db, { ...offered, previous: { sessions } })
    await call.get(SESSION, { cookie })
    await (await startAuth(db, offered)).auth.setSignInPolicy(REQUIRED)
    old = done.body.user.id
    const reply = await call.get(SESSION, { cookie: 'old_session=abc' })
    expect([reply.status, reply.cookies]).toEqual([401, []])
  })

  it('keeps the sessions of people who already pass it', async () => {
    const db = await database()
    const { auth, call, cookie } = await secondFactorAuth(db)
    await auth.setSignInPolicy(REQUIRED)
    expect((await call.get(SESSION, { cookie })).status).toBe(200)
    expect((await auth.signInPolicy()).accounts).toEqual([{ username: 'owner.one', secondFactor: true, recoveryCodes: 10 }])
  })
})

describe('a person who only had a passkey when it became required', () => {
  it('cannot be entered with the password, in this version or the one before', async () => {
    const db = await database()
    const { auth, call, cookie } = await completedAuth(db, offered)
    await addPasskey(call, cookie)
    expect(await userRow(db)).toMatchObject({ second_factor: false, password: expect.stringMatching(/^fast:/) })
    expect((await call.post(SIGN_IN, owner)).body.status).toBe('signed_in')

    expect((await auth.setSignInPolicy(REQUIRED)).accounts).toEqual([{ username: 'owner.one', secondFactor: true, recoveryCodes: 0 }])
    expect(await userRow(db)).toMatchObject({ second_factor: true, password: expect.stringMatching(/^second-factor:fast:/) })
    const reply = await call.post(SIGN_IN, owner)
    expect(reply.body).toEqual({ status: 'second_factor_required', methods: ['passkey'] })
    for (const path of ['/api/auth/totp/setup', '/api/auth/passkeys/options'])
      expect((await call.post(path, {}, { cookie: jar(reply.cookies) })).status, path).toBe(401)
  })

  it('gets recovery codes at the next sign-in', async () => {
    const db = await database()
    const { auth, call, cookie } = await completedAuth(db, offered)
    const { key } = await addPasskey(call, cookie)
    // 2단계 인증을 켜지 않은 계정에는 복구 코드 이야기를 하지 않는다.
    const before = await passkeySignIn(call, key)
    expect(before.body).not.toHaveProperty('recoveryCodesLeft')
    await auth.setSignInPolicy(REQUIRED)
    // 패스키로 들어와 있던 사람은 이미 두 단계를 거쳤다.
    expect((await call.get(SESSION, { cookie: jar(before.cookies) })).status).toBe(200)

    const reply = await passkeySignIn(call, key)
    expect(reply.body).toMatchObject({ status: 'signed_in', recoveryCodesLeft: 0 })
    const codes = (await call.post(CODES, {}, { cookie: jar(reply.cookies) })).body.recoveryCodes as string[]
    expect(codes).toHaveLength(10)
    expect((await passkeySignIn(call, key)).body.recoveryCodesLeft).toBe(10)
    // 기기를 잃었다.
    const step = jar((await call.post(SIGN_IN, owner)).cookies)
    const entered = await call.post('/api/auth/sign-in/second-factor', { recoveryCode: codes[0] }, { cookie: step })
    expect(entered.body).toMatchObject({ status: 'signed_in', recoveryCodesLeft: 9 })
  })

  it('counts as having none when the passkey belongs to an old address', async () => {
    const db = await database()
    const { call, cookie } = await completedAuth(db, offered)
    await addPasskey(call, cookie)
    const moved = await startAuth(db, offered, { PUBLIC_URL: 'https://new.example.com' })
    expect((await moved.auth.setSignInPolicy(REQUIRED)).accounts).toMatchObject([{ username: 'owner.one', secondFactor: false }])
    const at = { headers: { origin: 'https://new.example.com', host: 'new.example.com' } }
    expect((await moved.call.post(SIGN_IN, owner, at)).body.status).toBe('second_factor_setup_required')
  })

  it('is turned on too when the passkey is added on a server that has not noticed yet', async () => {
    const db = await database()
    const { call } = await completedAuth(db, offered)
    const key = new SoftwarePasskey(PUBLIC_URL)
    const cookie = await signedInBy(call)
    const { options, state } = (await call.post('/api/auth/passkeys/options', {}, { cookie })).body
    await db.owner.pool.query('CREATE TABLE public.late AS SELECT * FROM core.session')
    await (await startAuth(db, offered)).auth.setSignInPolicy(REQUIRED)
    await db.owner.pool.query('INSERT INTO core.session SELECT * FROM public.late')
    const reply = await call.post('/api/auth/passkeys', { state, response: key.register(options), name: 'x' }, { cookie })
    expect(reply.body.recoveryCodes).toHaveLength(10)
    expect(await userRow(db)).toMatchObject({ second_factor: true })
  })

  it('is turned on when the passkey is added while the command is at work', async () => {
    const db = await database()
    const { call, cookie } = await completedAuth(db, offered)
    const { options, state } = (await call.post('/api/auth/passkeys/options', {}, { cookie })).body
    const response = new SoftwarePasskey(PUBLIC_URL).register(options)
    const command = await db.owner.pool.connect()
    let adding: Promise<Reply>
    try {
      await command.query('BEGIN')
      await command.query('SELECT FROM core.instance FOR UPDATE')
      await command.query(`UPDATE core.instance SET sign_in_policy = '${REQUIRED}'`)
      adding = call.post('/api/auth/passkeys', { state, response, name: 'x' }, { cookie })
      await new Promise((resolve) => setTimeout(resolve, 200))
      await command.query('COMMIT')
    } finally {
      command.release()
    }
    expect((await adding).body.recoveryCodes).toHaveLength(10)
    expect((await adding).body.recoveryCodes).toHaveLength(10)
    expect(await userRow(db)).toMatchObject({ second_factor: true })
  })
})

describe('going back to the password', () => {
  it('leaves the second factor of everybody who turned it on', async () => {
    const db = await database()
    const { auth, call, events } = await secondFactorAuth(db)
    await auth.createAdmin({ username: 'second', password: PASSWORD })
    await auth.setSignInPolicy(REQUIRED)
    expect(await auth.setSignInPolicy('password')).toEqual({
      policy: 'password',
      changed: true,
      accounts: [
        { username: 'owner.one', secondFactor: true, recoveryCodes: 10 },
        { username: 'second', secondFactor: false, recoveryCodes: 0 },
      ],
    })
    expect(events.at(-1)).toMatchObject({ signInPolicy: { before: REQUIRED, after: 'password' } })
    expect((await call.post(SIGN_IN, owner)).body.status).toBe('second_factor_required')
    expect((await call.post(SIGN_IN, { login: 'second', password: PASSWORD })).body.status).toBe('signed_in')
  })

  it('turns it off only with the last passkey', async () => {
    const db = await database()
    const { auth, call, cookie } = await completedAuth(db, offered)
    const { key } = await addPasskey(call, cookie)
    await addPasskey(call, cookie)
    await auth.setSignInPolicy(REQUIRED)
    await auth.setSignInPolicy('password')
    const now = jar((await passkeySignIn(call, key)).cookies)
    const [first, last] = await idsOf(call, now)
    expect((await call.get(SECURITY, { cookie: now })).body).toMatchObject({ required: false, enabled: true })

    expect((await call.post('/api/auth/passkeys/remove', { id: last }, { cookie: now })).status).toBe(204)
    expect(await userRow(db)).toMatchObject({ second_factor: true })
    expect((await call.post(SIGN_IN, owner)).body.status).toBe('second_factor_required')
    expect((await call.post('/api/auth/passkeys/remove', { id: first }, { cookie: now })).status).toBe(204)
    expect(await userRow(db)).toMatchObject({ second_factor: false, password: expect.stringMatching(/^fast:/) })
    expect((await call.get(SECURITY, { cookie: now })).body).toMatchObject({ enabled: false })
    expect((await call.post(SIGN_IN, owner)).body.status).toBe('signed_in')
  })

  it('keeps it with the passkey when only the app is removed', async () => {
    const { call, cookie } = await secondFactorAuth(await database())
    await addPasskey(call, cookie)
    expect((await call.post('/api/auth/totp/remove', {}, { cookie })).status).toBe(204)
    expect((await call.get(SECURITY, { cookie })).body).toMatchObject({ enabled: true, totp: null, recoveryCodesLeft: 10 })
    expect((await call.post(SIGN_IN, owner)).body).toEqual({ status: 'second_factor_required', methods: ['recovery_code', 'passkey'] })
  })
})

it('a server that has not noticed yet does not let the last one go', async () => {
  const db = await database()
  const { call, cookie } = await secondFactorAuth(db)
  expect((await call.get(SECURITY, { cookie })).body.required).toBe(false)
  await (await startAuth(db, offered)).auth.setSignInPolicy(REQUIRED)
  expect((await call.post('/api/auth/totp/remove', {}, { cookie })).body.reason).toBe('last_second_factor')
  expect(await userRow(db)).toMatchObject({ second_factor: true })
})
