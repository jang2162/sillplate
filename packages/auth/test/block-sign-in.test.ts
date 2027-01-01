import { startPostgres } from '@sillplate/testing'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { AuthOptions } from '../src/auth.ts'
import { readCookie } from '../src/request.ts'
import { SoftwarePasskey } from './authenticator.ts'
import { completedAuth, jar, PASSWORD, PUBLIC_URL, recordQueries, rolesDatabase, SECOND_FACTOR, secondFactorAuth } from './helpers.ts'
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
const SECOND = '/api/auth/sign-in/second-factor'
const owner = { login: 'owner.one', password: PASSWORD }
const TEXT = '비활성화된 계정입니다. 관리자에게 문의하세요.'
const refused = { status: 403, cookies: [], body: { code: 'permission_denied', reason: 'account_blocked', userMessage: TEXT } }

/** 서비스의 「비활성」. `names`에 넣으면 막힌다. */
function blocking() {
  const names = new Set<string>()
  const blockSignIn = vi.fn<NonNullable<AuthOptions['blockSignIn']>>(async ({ username }) =>
    names.has(username) ? { userMessage: TEXT } : null,
  )
  return { names, blockSignIn }
}
const sessionCount = async (db: TestDb) => (await db.owner.pool.query('SELECT FROM core.session')).rowCount
const withoutId = (reply: Reply) => ({ ...reply, body: { ...reply.body, requestId: '' } })

async function addPasskey({ call, cookie }: Pick<TestAuth, 'call'> & { cookie: string }) {
  const key = new SoftwarePasskey(PUBLIC_URL)
  const { options, state } = (await call.post('/api/auth/passkeys/options', {}, { cookie })).body
  const reply = await call.post('/api/auth/passkeys', { state, response: key.register(options), name: 'Mac' }, { cookie })
  expect(reply.status).toBe(200)
  return key
}

describe('a blocked account', () => {
  it('is told so only after the right password', async () => {
    const db = await database()
    const { names, blockSignIn } = blocking()
    const { call, events } = await completedAuth(db, { blockSignIn })
    names.add('owner.one')
    const before = await sessionCount(db)
    expect(await call.post(SIGN_IN, owner)).toMatchObject(refused)
    expect(events.at(-1)).toMatchObject({
      action: 'auth.login_failed',
      outcome: 'denied',
      method: 'password',
      user: { username: 'owner.one' },
    })
    expect(await sessionCount(db)).toBe(before)
    names.clear()
    expect((await call.post(SIGN_IN, owner)).status).toBe(200)
  })

  it('looks like everybody else to someone who does not know the password', async () => {
    const db = await database()
    const { names, blockSignIn } = blocking()
    const { auth, call } = await completedAuth(db, { blockSignIn })
    await auth.createAdmin({ username: 'blocked', password: PASSWORD })
    names.add('blocked')
    blockSignIn.mockClear()
    const queries = recordQueries()
    const wrong = async (login: string) => {
      const from = queries().length
      const reply = withoutId(await call.post(SIGN_IN, { login, password: 'wrong password here' }))
      // 이름만 빼고 같은 일을 한다. 걸리는 시간도 같다.
      return {
        reply,
        work: queries()
          .slice(from)
          .map((q) => q.replaceAll(login, 'NAME')),
      }
    }
    const blocked = await wrong('blocked')
    expect(blocked).toEqual(await wrong('owner.one'))
    expect(blocked).toEqual(await wrong('nobody'))
    expect(blocked.reply).toMatchObject({ status: 401, body: { reason: 'invalid_credentials' } })
    expect(blockSignIn).not.toHaveBeenCalled()
  })

  it('does not use up its attempts while it is blocked', async () => {
    const { names, blockSignIn } = blocking()
    const { call } = await completedAuth(await database(), { blockSignIn })
    names.add('owner.one')
    for (let i = 0; i < 12; i++) expect((await call.post(SIGN_IN, owner)).status).toBe(403)
    names.clear()
    expect((await call.post(SIGN_IN, owner)).status).toBe(200)
  })

  it('is stopped before the second step, and a code or a recovery code is neither judged nor spent', async () => {
    const db = await database()
    const { names, blockSignIn } = blocking()
    const { call, code, recoveryCodes } = await secondFactorAuth(db, { blockSignIn })
    const step = { cookie: jar((await call.post(SIGN_IN, owner)).cookies) }
    names.add('owner.one') // 비밀번호를 맞힌 뒤에 막혔다.
    const valid = code()
    for (const body of [{ code: valid }, { code: '000000' }, { recoveryCode: recoveryCodes[0] }, { recoveryCode: 'AAAAA-AAAAA-AAAAA' }]) {
      expect(await call.post(SECOND, body, step)).toMatchObject(refused)
    }
    expect(await call.post(SIGN_IN, owner)).toMatchObject(refused) // 수단을 알려 주지 않는다.
    names.clear()
    expect((await call.post(SECOND, { code: valid }, step)).status).toBe(200)
    expect((await call.post(SECOND, { recoveryCode: recoveryCodes[0] }, step)).status).toBe(200)
  })

  it('cannot come in with a passkey, and a wrong passkey says nothing about it', async () => {
    const db = await database()
    const { names, blockSignIn } = blocking()
    const started = await completedAuth(db, { blockSignIn, secondFactor: SECOND_FACTOR })
    const { call } = started
    const key = await addPasskey(started)
    const signIn = async (used: SoftwarePasskey) => {
      const { options, state } = (await call.post('/api/auth/passkeys/sign-in/options')).body
      return call.post('/api/auth/passkeys/sign-in', { state, response: used.signIn(options) })
    }
    names.add('owner.one')
    const before = await sessionCount(db)
    expect(await signIn(key)).toMatchObject(refused)
    expect(await sessionCount(db)).toBe(before)
    blockSignIn.mockClear()
    const stranger = new SoftwarePasskey(PUBLIC_URL)
    stranger.register((await call.post('/api/auth/passkeys/options', {}, { cookie: started.cookie })).body.options)
    expect((await signIn(stranger)).body.reason).toBe('passkey_invalid')
    expect(blockSignIn).not.toHaveBeenCalled()
    names.clear()
    expect((await signIn(key)).status).toBe(200)
  })

  it('cannot enrol its way in where a second factor is required', async () => {
    const db = await database()
    const { names, blockSignIn } = blocking()
    const { auth, call } = await completedAuth(db, { blockSignIn, secondFactor: SECOND_FACTOR })
    await auth.setSignInPolicy('password_and_second_factor')
    const step = { cookie: jar((await call.post(SIGN_IN, owner)).cookies) }
    names.add('owner.one')
    expect(await call.post('/api/auth/totp/setup', {}, step)).toMatchObject(refused)
    expect((await db.owner.pool.query('SELECT FROM core.totp')).rowCount).toBe(0)
  })

  it('cannot use a recovery link, which stays good for when it is let back in', async () => {
    const db = await database()
    const { names, blockSignIn } = blocking()
    const { auth, call } = await completedAuth(db, { blockSignIn })
    const { key } = await auth.createRecoveryLink('owner.one')
    names.add('owner.one')
    const next = 'another long sentence here'
    expect(await call.post('/api/auth/recover/check', { key })).toMatchObject(refused)
    expect(await call.post('/api/auth/recover', { key, password: next })).toMatchObject(refused)
    blockSignIn.mockClear()
    expect((await call.post('/api/auth/recover/check', { key: 'AAAAA-AAAAA-AAAAA-AAAAA' })).body.reason).toBe('recovery_key_invalid')
    expect(blockSignIn).not.toHaveBeenCalled()
    expect((await call.post(SIGN_IN, { ...owner, password: next })).status).toBe(401)
    names.clear()
    expect((await call.post('/api/auth/recover', { key, password: next })).status).toBe(204)
    names.add('owner.one')
    expect(await call.post(SIGN_IN, { ...owner, password: next })).toMatchObject(refused) // 복구 뒤의 로그인도 같은 문이다.
  })

  it('is not carried over from an old cookie', async () => {
    const db = await database()
    const { names, blockSignIn } = blocking()
    let userId = ''
    const { auth, done } = await completedAuth(db, {
      blockSignIn,
      previous: {
        sessions: { find: async (r) => (readCookie(r, 'old') ? userId : null), revoke: async () => [], revokeAll: async () => undefined },
      },
    })
    userId = done.body.user.id
    const request = { method: 'GET', path: '/api/notes', headers: { cookie: 'old=1' } }
    names.add('owner.one')
    const before = await sessionCount(db)
    expect((await auth.authenticate(request)).value).toBeNull()
    expect(await auth.peekSession(request)).toBeNull()
    expect(await sessionCount(db)).toBe(before)
    names.clear()
    expect((await auth.authenticate(request)).value?.user.username).toBe('owner.one')
  })

  it('leaves no session when it is blocked while signing in', async () => {
    const db = await database()
    let asked = 0
    const { call } = await completedAuth(db, { blockSignIn: async () => (++asked > 2 ? { userMessage: TEXT } : null) })
    const before = await sessionCount(db)
    asked = 1 // 비밀번호를 확인할 때는 괜찮았고, 세션을 만드는 사이에 막혔다.
    expect(await call.post(SIGN_IN, owner)).toMatchObject(refused)
    expect(await sessionCount(db)).toBe(before)
  })

  it('has a text of its own when the service gives none, and a broken check lets nobody in', async () => {
    const db = await database()
    const answer: { block: () => Promise<object | null> } = { block: async () => null }
    const { call } = await completedAuth(db, { blockSignIn: () => answer.block() })
    answer.block = async () => ({})
    expect((await call.post(SIGN_IN, owner)).body.userMessage).toBe('이 계정으로는 로그인할 수 없습니다. 관리자에게 문의하세요.')
    answer.block = async () => {
      throw new Error('the member table is gone')
    }
    await expect(call.post(SIGN_IN, owner)).rejects.toThrow('the member table is gone')
  })

  it('is not asked about when the service has nothing to block', async () => {
    const { call } = await completedAuth(await database())
    const queries = recordQueries()
    expect((await call.post(SIGN_IN, owner)).status).toBe(200)
    expect(queries().filter((q) => q.includes('core.session') || q.includes('"session"')).length).toBeLessThan(3)
  })
})
