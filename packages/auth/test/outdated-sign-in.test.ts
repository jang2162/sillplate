/** 확인한 것이 바뀌는 순간에 끝나는 로그인. 바꾼 뒤에는 앞의 것으로 시작한 로그인이 남지 않아야 한다. */
import { createHash, randomBytes } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { startPostgres } from '@sillplate/testing'
import type pg from 'pg'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { adoptAccounts } from '../src/adopt.ts'
import type { AuthOptions, PreviousLogin } from '../src/auth.ts'
import { readCookie } from '../src/request.ts'
import * as store from '../src/store.ts'
import { SoftwarePasskey } from './authenticator.ts'
import { authenticatorClock, completedAuth, jar, PASSWORD, PUBLIC_URL, rolesDatabase, SECOND_FACTOR, silentAuth } from './helpers.ts'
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

const NEW_PASSWORD = 'another long passphrase'
const SIGN_IN = '/api/auth/sign-in'
const SECOND = '/api/auth/sign-in/second-factor'
const owner = { login: 'owner.one', password: PASSWORD }

type Call = TestAuth['call']

/** 잠금을 기다리는 문장이 생기거나 `done`이 끝날 때까지. */
async function settledOrWaiting(db: TestDb, done: Promise<unknown>, n = 1): Promise<void> {
  let settled = false
  void done.then(
    () => (settled = true),
    () => (settled = true),
  )
  for (let i = 0; i < 400 && !settled; i++) {
    const { rows } = await db.owner.pool.query(
      "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
    )
    if (rows[0].n >= n) return
    await sleep(10)
  }
}

/**
 * `at.check`은 로그인이 확인을 마치고 세션을 만들기 전에 한 번 불린다(`blockSignIn`이 그 자리에 있다).
 * 옛 로그인의 세션은 표 하나다. 쿠키 `old`가 그 표에 줄이 있는 동안 통한다.
 */
async function service(extra: Partial<AuthOptions> = {}) {
  const db = await rolesDatabase(server.url)
  open.push(db)
  await db.owner.pool.query(`CREATE TABLE public.old_session (user_id uuid);
    GRANT SELECT, DELETE ON public.old_session TO "${new URL(db.url).username}"`)
  const previous: PreviousLogin = {
    sessions: {
      find: async (request) =>
        readCookie(request, 'old') ? ((await db.pool.query('SELECT user_id FROM public.old_session')).rows[0]?.user_id ?? null) : null,
      revoke: async () => [],
      revokeAll: (client, userId) => client.query('DELETE FROM public.old_session WHERE user_id = $1', [userId]),
    },
    savePassword: async () => undefined,
  }
  const at: { check: (() => Promise<unknown>) | null } = { check: null }
  const blockSignIn = async () => {
    const { check } = at
    at.check = null
    await check?.()
    return null
  }
  const clock = authenticatorClock()
  const started = await completedAuth(db, { secondFactor: SECOND_FACTOR, appSignIn: true, previous, blockSignIn, ...extra })
  const userId: string = started.done.body.user.id
  /** 바꾸는 쪽은 다른 프로세스다. `pause`는 세션을 끊은 뒤 커밋하기 전에 기다릴 것이다. */
  const another = (pause?: () => Promise<unknown>) =>
    silentAuth(db, {
      secondFactor: SECOND_FACTOR,
      previous: {
        ...previous,
        sessions: {
          ...previous.sessions!,
          revokeAll: async (client, id) => {
            await previous.sessions!.revokeAll(client, id)
            await pause?.()
          },
        },
      },
    })
  const sessions = async () =>
    (await db.owner.pool.query('SELECT count(*)::int AS n FROM core.session WHERE user_id = $1', [userId])).rows[0].n as number
  return { ...started, db, clock, at, another, userId, sessions }
}
type Service = Awaited<ReturnType<typeof service>>

/** 복구 링크로 비밀번호를 바꾼다. 그 사람의 세션이 모두 끊긴다. */
async function recovery(s: Service, pause?: () => Promise<unknown>, opts?: { resetSecondFactor?: boolean }) {
  const auth = s.another(pause)
  const { key } = await auth.createRecoveryLink('owner.one', opts)
  return async () => {
    const route = auth.routes.find((r) => r.path === '/api/auth/recover')!
    const headers = { host: 'stamp.example.com', origin: PUBLIC_URL }
    const reply = await route.handle({
      method: 'POST',
      path: route.path,
      headers,
      body: { key, password: NEW_PASSWORD },
      encrypted: true,
      remoteAddress: '203.0.113.20',
    })
    expect(reply.status).toBe(204)
  }
}

async function turnOnTotp(s: Service, cookie: string) {
  const { secret, state } = (await s.call.post('/api/auth/totp/setup', {}, { cookie })).body
  return { secret: secret as string, finish: () => s.call.post('/api/auth/totp', { state, code: s.clock.next(secret) }, { cookie }) }
}

async function addPasskey(call: Call, cookie: string): Promise<SoftwarePasskey> {
  const key = new SoftwarePasskey(PUBLIC_URL)
  const { options, state } = (await call.post('/api/auth/passkeys/options', {}, { cookie })).body
  const reply = await call.post('/api/auth/passkeys', { state, response: key.register(options), name: 'Mac' }, { cookie })
  expect(reply.status).toBe(200)
  return key
}

async function passkeySignIn(call: Call, key: SoftwarePasskey): Promise<Reply> {
  const { options, state } = (await call.post('/api/auth/passkeys/sign-in/options', {})).body
  return call.post('/api/auth/passkeys/sign-in', { state, response: key.signIn(options) })
}

/** 비밀번호를 맞힌 데까지 가고, 마지막 한 걸음을 돌려준다. */
const WAYS: Record<string, { reason: string; ready(s: Service): Promise<() => Promise<Reply>> }> = {
  'a password': {
    reason: 'invalid_credentials',
    ready: async (s) => () => s.call.post(SIGN_IN, owner),
  },
  'a code after the password': {
    reason: 'sign_in_expired',
    async ready(s) {
      const totp = await turnOnTotp(s, s.cookie)
      expect((await totp.finish()).status).toBe(200)
      const step = jar((await s.call.post(SIGN_IN, owner)).cookies)
      return () => s.call.post(SECOND, { code: s.clock.next(totp.secret) }, { cookie: step })
    },
  },
  'a recovery code after the password': {
    reason: 'sign_in_expired',
    async ready(s) {
      const { recoveryCodes } = (await (await turnOnTotp(s, s.cookie)).finish()).body
      const step = jar((await s.call.post(SIGN_IN, owner)).cookies)
      return () => s.call.post(SECOND, { recoveryCode: recoveryCodes[0] }, { cookie: step })
    },
  },
  'enrolling after the password': {
    reason: 'sign_in_expired',
    async ready(s) {
      await s.auth.setSignInPolicy('password_and_second_factor')
      const step = jar((await s.call.post(SIGN_IN, owner)).cookies)
      return (await turnOnTotp(s, step)).finish
    },
  },
  'an app approved with a passkey': {
    reason: 'app_sign_in_expired',
    async ready(s) {
      const key = await addPasskey(s.call, s.cookie)
      const verifier = randomBytes(32).toString('base64url')
      const verifierHash = createHash('sha256').update(verifier).digest('base64url')
      const { request } = (await s.call.post('/api/auth/app-sign-in/start', { verifierHash })).body
      const { options, state } = (await s.call.post('/api/auth/app-sign-in/options', { request })).body
      const approved = await s.call.post('/api/auth/app-sign-in/approve', { request, state, response: key.signIn(options) })
      return () => s.call.post('/api/auth/app-sign-in/finish', { request, verifier, code: approved.body.code })
    },
  },
}

describe.each(Object.entries(WAYS))('signing in with %s', (_, { reason, ready }) => {
  const refused = { status: 401, cookies: [], body: { reason } }

  it('works while nothing changes', async () => {
    const s = await service()
    const finish = await ready(s)
    expect((await finish()).status).toBe(200)
  })

  it('leaves nothing when the password changed after it was checked', async () => {
    const s = await service()
    const finish = await ready(s)
    s.at.check = await recovery(s)
    expect(await finish()).toMatchObject(refused)
    expect(await s.sessions()).toBe(0)
  })

  it('leaves nothing when the password is being changed as the session is made', async () => {
    const s = await service()
    const finish = await ready(s)
    const go = Promise.withResolvers<void>()
    const ended = Promise.withResolvers<void>()
    const change = await recovery(s, () => (ended.resolve(), go.promise))
    let changed: Promise<unknown> | undefined
    s.at.check = () => ((changed = change()), ended.promise)
    const finished = finish()
    await ended.promise
    await settledOrWaiting(s.db, finished)
    go.resolve()
    await changed
    expect(await finished).toMatchObject(refused)
    expect(await s.sessions()).toBe(0)
  })
})

describe('the authenticator app', () => {
  /** 코드를 견준 뒤, 세션을 넣기 전에 멈춘다. 세션은 계정을 가리키므로 그 줄을 쥐고 있으면 들어가지 못한다. */
  async function between(s: Service, secret: string, meanwhile: (holder: pg.PoolClient) => Promise<unknown>): Promise<Reply> {
    const step = jar((await s.call.post(SIGN_IN, owner)).cookies)
    const code = s.clock.next(secret)
    const holder = await s.db.owner.pool.connect()
    try {
      await holder.query('BEGIN')
      await holder.query('SELECT FROM core."user" WHERE id = $1 FOR UPDATE', [s.userId])
      const late = s.call.post(SECOND, { code }, { cookie: step })
      await settledOrWaiting(s.db, late)
      await meanwhile(holder)
      await holder.query('COMMIT')
      return await late
    } finally {
      holder.release()
    }
  }
  const enrolled = async () => {
    const s = await service()
    const { secret, finish } = await turnOnTotp(s, s.cookie)
    expect((await finish()).status).toBe(200)
    return { s, secret }
  }

  it('leaves no sign-in with a code of the old one when it is replaced', async () => {
    const { s, secret } = await enrolled()
    const reply = await between(s, secret, async (holder) => {
      const { secret: sealed } = (await store.findTotp(holder, s.userId))!
      await store.saveTotp(holder, s.userId, sealed, 0)
      await store.deleteSessions(holder, s.userId)
    })
    expect(reply).toMatchObject({ status: 401, cookies: [], body: { reason: 'sign_in_expired' } })
    expect(await s.sessions()).toBe(0)
  })

  it('leaves no sign-in with its code when it is removed', async () => {
    const { s, secret } = await enrolled()
    const reply = await between(s, secret, async (holder) => {
      await store.deleteTotp(holder, s.userId)
      await store.deleteSessions(holder, s.userId)
    })
    expect(reply).toMatchObject({ status: 401, cookies: [] })
    expect(await s.sessions()).toBe(0)
  })

  it('keeps the sign-in when its secret is only sealed with another key', async () => {
    const { s, secret } = await enrolled()
    const reply = await between(s, secret, async () => {
      const rotated = `k2:${Buffer.alloc(32, 9).toString('base64')},${SECOND_FACTOR.encryptionKeys}`
      const report = await silentAuth(s.db, { secondFactor: { encryptionKeys: rotated } }).renewSecrets()
      expect(report.renewed).toBe(1)
    })
    expect(reply.status).toBe(200)
    expect((await s.call.get('/api/auth/session', { cookie: jar(reply.cookies) })).status).toBe(200)
  })

  it('makes a password alone useless from the moment it is turned on', async () => {
    const s = await service()
    const { finish } = await turnOnTotp(s, s.cookie)
    s.at.check = async () => expect((await finish()).status).toBe(200)
    const cookie = jar((await s.call.post(SIGN_IN, owner)).cookies)
    expect((await s.call.get('/api/auth/session', { cookie })).status).toBe(401)
    const request = { method: 'GET', path: '/api/notes', headers: { cookie } }
    expect((await s.auth.authenticate(request)).value).toBeNull()
    expect(await s.auth.peekSession(request)).toBeNull()
  })
})

describe('a cookie of the previous sign-in', () => {
  const request = { method: 'GET', path: '/api/notes', headers: { cookie: 'old=1' } }
  const keep = (s: Service) => s.db.owner.pool.query('INSERT INTO public.old_session VALUES ($1)', [s.userId])

  it.each([
    ['the password changes', (s: Service, pause?: () => Promise<unknown>) => recovery(s, pause)],
    ['the sessions are ended', async (s: Service, pause?: () => Promise<unknown>) => () => s.another(pause).endSessions(s.userId)],
  ])('opens nothing when %s while it is being exchanged', async (_, changing) => {
    const before = await service()
    await keep(before)
    before.at.check = await changing(before)
    expect((await before.auth.authenticate(request)).value).toBeNull()
    expect(await before.sessions()).toBe(0)

    const s = await service()
    await keep(s)
    const go = Promise.withResolvers<void>()
    const ended = Promise.withResolvers<void>()
    const change = await changing(s, () => (ended.resolve(), go.promise))
    let changed: Promise<unknown> | undefined
    s.at.check = () => ((changed = change()), ended.promise)
    const exchanged = s.auth.authenticate(request)
    await ended.promise
    await settledOrWaiting(s.db, exchanged)
    go.resolve()
    await changed
    expect((await exchanged).value).toBeNull()
    expect(await s.sessions()).toBe(0)
  })

  it('is still exchanged while nothing changes', async () => {
    const s = await service()
    await keep(s)
    expect((await s.auth.authenticate(request)).value?.user.id).toBe(s.userId)
  })
})

describe('a passkey on its own', () => {
  it('does not care about the password', async () => {
    const s = await service()
    const key = await addPasskey(s.call, s.cookie)
    s.at.check = await recovery(s)
    const reply = await passkeySignIn(s.call, key)
    expect(reply.status).toBe(200)
    expect((await s.call.get('/api/auth/session', { cookie: jar(reply.cookies) })).body.user.id).toBe(s.userId)
  })

  it('opens nothing when it was removed after it was checked', async () => {
    const s = await service()
    const key = await addPasskey(s.call, s.cookie)
    const { passkeys } = (await s.call.get('/api/auth/security', { cookie: s.cookie })).body
    s.at.check = async () =>
      expect((await s.call.post('/api/auth/passkeys/remove', { id: passkeys[0].id }, { cookie: s.cookie })).status).toBe(204)
    expect(await passkeySignIn(s.call, key)).toMatchObject({ status: 401, cookies: [], body: { reason: 'passkey_invalid' } })
    expect(await s.sessions()).toBe(1)
  })
})

describe('changing the password', () => {
  const change = '/api/auth/change-password'
  const stored = async (s: Service) =>
    (await s.db.owner.pool.query('SELECT password FROM core.account WHERE user_id = $1', [s.userId])).rows[0].password as string

  it('from a session with the old one does not undo a recovery that came first', async () => {
    const s = await service()
    const go = Promise.withResolvers<void>()
    const ended = Promise.withResolvers<void>()
    const recover = (await recovery(s, () => (ended.resolve(), go.promise)))()
    await ended.promise
    const late = s.call.post(change, { currentPassword: PASSWORD, newPassword: 'a third long passphrase' }, { cookie: s.cookie })
    await settledOrWaiting(s.db, late)
    go.resolve()
    await recover
    expect(await late).toMatchObject({ status: 401, body: { reason: 'invalid_credentials' } })
    expect((await s.call.post(SIGN_IN, { ...owner, password: NEW_PASSWORD })).status).toBe(200)
  })

  it('keeps the mark of a second factor that is being turned on', async () => {
    const s = await service()
    const totp = await turnOnTotp(s, s.cookie)
    // 끊을 다른 세션이 없으면 세션의 잠금이 둘을 차례로 세워 주지 않는다.
    const holder = await s.db.owner.pool.connect()
    try {
      await holder.query('BEGIN')
      await holder.query('SELECT FROM core.account WHERE user_id = $1 FOR UPDATE', [s.userId])
      const on = totp.finish()
      await settledOrWaiting(s.db, on)
      const changed = s.call.post(change, { currentPassword: PASSWORD, newPassword: NEW_PASSWORD }, { cookie: s.cookie })
      await settledOrWaiting(s.db, changed, 2)
      await holder.query('COMMIT')
      expect((await on).status).toBe(200)
      expect((await changed).status).toBe(204)
    } finally {
      holder.release()
    }
    expect(await stored(s)).toMatch(/^second-factor:/)
  })

  it('by a recovery that resets the second factor does not deadlock with somebody enrolling', async () => {
    const s = await service()
    await s.auth.setSignInPolicy('password_and_second_factor')
    const step = jar((await s.call.post(SIGN_IN, owner)).cookies)
    const totp = await turnOnTotp(s, step)
    const go = Promise.withResolvers<void>()
    const ended = Promise.withResolvers<void>()
    const recover = (await recovery(s, () => (ended.resolve(), go.promise), { resetSecondFactor: true }))()
    await ended.promise
    const enrolled = totp.finish()
    await settledOrWaiting(s.db, enrolled)
    go.resolve()
    await recover
    expect(await enrolled).toMatchObject({ status: 401 })
    expect((await s.db.owner.pool.query('SELECT second_factor FROM core."user" WHERE id = $1', [s.userId])).rows[0].second_factor).toBe(
      false,
    )
  })

  it('by a migration that brings a newer one leaves no sign-in with the old one', async () => {
    const s = await service()
    const holder = await s.db.owner.pool.connect()
    try {
      await holder.query('BEGIN')
      await holder.query('SELECT FROM core.account WHERE user_id = $1 FOR UPDATE', [s.userId])
      let adopted: Promise<unknown> | undefined
      s.at.check = () => {
        adopted = adoptAccounts(s.db.owner.pool, { accounts: [{ id: s.userId, passwordHash: 'fast:newer' }] })
        return settledOrWaiting(s.db, adopted)
      }
      const late = s.call.post(SIGN_IN, owner)
      await settledOrWaiting(s.db, late, 2)
      await holder.query('COMMIT')
      await adopted
      expect(await late).toMatchObject({ status: 401, cookies: [] })
    } finally {
      holder.release()
    }
    expect(await s.sessions()).toBe(0)
  })

  it('is not done by signing in, whatever the hash looks like', async () => {
    const s = await service()
    const before = await stored(s)
    expect((await s.call.post(SIGN_IN, owner)).status).toBe(200)
    expect(await stored(s)).toBe(before)
  })
})
