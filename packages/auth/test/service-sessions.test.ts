import { randomBytes, randomUUID } from 'node:crypto'
import { createServer, get } from 'node:http'
import type { IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { startPostgres } from '@sillplate/testing'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { fromIncoming, readCookie } from '../src/request.ts'
import type { AuthRequest } from '../src/request.ts'
import type { AuthOptions, PreviousLogin } from '../src/auth.ts'
import {
  authenticatorClock,
  completedAuth,
  jar,
  PASSWORD,
  PUBLIC_URL,
  recordQueries,
  rolesDatabase,
  SECOND_FACTOR,
  secondFactorAuth,
  silentAuth,
} from './helpers.ts'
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
const owner = { login: 'owner.one', password: PASSWORD }

/** socket.io의 악수. */
const handshake = (cookie?: string, headers: Record<string, string> = {}): AuthRequest => ({
  method: 'GET',
  path: '/socket.io/',
  headers: { host: 'stamp.example.com', origin: PUBLIC_URL, upgrade: 'websocket', ...(cookie ? { cookie } : {}), ...headers },
  remoteAddress: '203.0.113.9',
})
const sessions = async (db: TestDb) =>
  (await db.owner.pool.query('SELECT id, expires_at, updated_at FROM core.session ORDER BY created_at, id')).rows
const age = (db: TestDb) =>
  db.owner.pool.query(`UPDATE core.session SET expires_at = now() + interval '27 days', updated_at = now() - interval '3 days'`)

/** 옛 로그인. 쿠키의 값이 곧 사람이다. */
const oldLogin = (people: Map<string, string>): PreviousLogin['sessions'] => ({
  find: async (request) => people.get(readCookie(request, 'old') ?? '') ?? null,
  revoke: async () => ['old=; Max-Age=0; Path=/'],
  revokeAll: async () => undefined,
})

describe('peekSession, where no cookie can be set', () => {
  it('knows the person but leaves the lifetime for a request that can renew the cookie', async () => {
    const db = await database()
    const { auth, cookie } = await completedAuth(db)
    await age(db)
    const before = await sessions(db)
    const seen = await auth.peekSession(handshake(cookie))
    expect(seen).toMatchObject({ user: { username: 'owner.one' }, session: { id: before[0].id } })
    expect(await sessions(db)).toEqual(before)
    // 악수가 늘렸다면 여기서 쿠키가 오지 않아 브라우저의 쿠키가 먼저 끝난다.
    expect((await auth.authenticate({ ...handshake(cookie), headers: { cookie } })).cookies).not.toEqual([])
  })

  it('accepts an old cookie without making a session, every time', async () => {
    const db = await database()
    const people = new Map<string, string>()
    const { auth, done } = await completedAuth(db, { previous: { sessions: oldLogin(people) } })
    people.set('v1', done.body.user.id)
    const count = (await sessions(db)).length
    for (let i = 0; i < 3; i++) {
      expect(await auth.peekSession(handshake('old=v1'))).toEqual({ user: done.body.user, session: null })
    }
    expect(await sessions(db)).toHaveLength(count)
    expect(await auth.peekSession(handshake('old=nobody'))).toBeNull()
  })

  it('does not let an old cookie past a second factor, whoever turned it on', async () => {
    const people = new Map<string, string>()
    const previous = { sessions: oldLogin(people) }
    const on = await secondFactorAuth(await database(), { previous })
    people.set('v1', on.done.body.user.id)
    expect(await on.auth.peekSession(handshake('old=v1'))).toBeNull()

    const db = await database()
    const required = await completedAuth(db, { previous, secondFactor: SECOND_FACTOR })
    people.set('v2', required.done.body.user.id)
    expect(await required.auth.peekSession(handshake('old=v2'))).not.toBeNull()
    await silentAuth(db, { secondFactor: SECOND_FACTOR }).setSignInPolicy('password_and_second_factor') // 다른 프로세스의 명령
    expect(await required.auth.peekSession(handshake('old=v2'))).toBeNull()
    expect(await required.auth.peekSession(handshake(required.cookie))).toBeNull()
  })

  it('does not accept a session that is no longer enough', async () => {
    const db = await database()
    const { auth, cookie } = await secondFactorAuth(db)
    expect(await auth.peekSession(handshake(cookie))).not.toBeNull()
    await db.owner.pool.query('UPDATE core.session SET second_factor = false') // 앞 버전이 비밀번호만으로 만든 세션과 같다.
    expect(await auth.peekSession(handshake(cookie))).toBeNull()
  })

  it('refuses a page of another site, with or without an upgrade header', async () => {
    const { auth, cookie } = await completedAuth(await database())
    const foreign = { origin: 'https://evil.example' }
    await expect(auth.peekSession(handshake(cookie, foreign))).rejects.toMatchObject({ status: 403, reason: 'cross_origin' })
    const { upgrade: _, ...polling } = handshake(cookie, foreign).headers
    await expect(auth.peekSession({ ...handshake(), headers: polling })).rejects.toMatchObject({ status: 403 })
    expect(await auth.peekSession(handshake())).toBeNull()
  })

  it('reads a raw Node.js request', async () => {
    const seen: AuthRequest[] = []
    const http = createServer((request: IncomingMessage, response) => {
      seen.push(fromIncoming(request))
      response.end()
    })
    await new Promise<void>((done) => http.listen(0, '127.0.0.1', done))
    const { port } = http.address() as AddressInfo
    await new Promise<void>((done) =>
      get({ port, host: '127.0.0.1', path: '/ws?org=a', headers: { cookie: 'a=b' } }, (r) => r.resume().on('end', done)),
    )
    await new Promise((done) => http.close(done))
    expect(seen[0]).toMatchObject({ method: 'GET', path: '/ws', headers: { cookie: 'a=b' }, remoteAddress: '127.0.0.1', encrypted: false })
  })
})

describe('liveSessions', () => {
  it('tells which of the given sessions still open the server, in one query', async () => {
    const db = await database()
    const { auth, call } = await completedAuth(db)
    await call.post(SIGN_IN, owner)
    const [first, second] = await sessions(db)
    await db.owner.pool.query(`UPDATE core.session SET expires_at = now() - interval '1 second' WHERE id = $1`, [first.id])
    const queries = recordQueries()
    const live = await auth.liveSessions([first.id, second.id, randomUUID(), 'old-style-id', randomBytes(16).toString('hex')])
    expect([...live]).toEqual([second.id])
    expect(queries()).toHaveLength(1)
    expect(await auth.liveSessions([])).toEqual(new Set())
    expect(await auth.liveSessions(['old-style-id'])).toEqual(new Set())
    expect(queries()).toHaveLength(1)
  })

  it('sees what another process ended or stopped accepting', async () => {
    const db = await database()
    const ended: string[] = []
    const { auth, call } = await completedAuth(db, { secondFactor: SECOND_FACTOR, onSessionsEnded: (ids) => ended.push(...ids) })
    await call.post(SIGN_IN, owner)
    const ids = (await sessions(db)).map((s) => s.id)
    expect((await auth.liveSessions(ids)).size).toBe(2)
    const told: string[] = []
    const command = silentAuth(db, { secondFactor: SECOND_FACTOR, onSessionsEnded: (some) => told.push(...some) })
    await command.setSignInPolicy('password_and_second_factor')
    expect(told.sort()).toEqual([...ids].sort())
    expect(ended).toEqual([]) // 서버는 모른다. 그래서 묻는다.
    expect((await auth.liveSessions(ids)).size).toBe(0)
  })

  it('does not count a session that skipped the second factor', async () => {
    const db = await database()
    const { auth } = await secondFactorAuth(db)
    const [session] = await sessions(db)
    expect((await auth.liveSessions([session.id])).size).toBe(1)
    await db.owner.pool.query('UPDATE core.session SET second_factor = false')
    expect((await auth.liveSessions([session.id])).size).toBe(0)
    await db.owner.pool.query('UPDATE core."user" SET second_factor = false')
    expect((await auth.liveSessions([session.id])).size).toBe(1)
    await db.owner.pool.query(`UPDATE core.instance SET sign_in_policy = 'password_and_second_factor'`)
    expect((await auth.liveSessions([session.id])).size).toBe(0)
  })
})

describe('onSessionsEnded', () => {
  /** 두 기기에서 로그인한 서버. `mine`은 지금 기기, `other`는 다른 기기의 세션이다. */
  async function twoDevices<T>(start: (db: TestDb, extra: Partial<AuthOptions>) => Promise<T>) {
    const db = await database()
    const ended = vi.fn()
    const started = await start(db, { secondFactor: SECOND_FACTOR, onSessionsEnded: ended })
    return { ...started, db, ended, ids: async () => (await sessions(db)).map((s) => s.id as string) }
  }

  it('names the other devices after a password change, and everything after a recovery', async () => {
    const { auth, call, cookie, ended, ids } = await twoDevices(completedAuth)
    const [mine] = await ids()
    await call.post(SIGN_IN, owner)
    const other = (await ids()).find((id) => id !== mine)
    const next = 'another long sentence here'
    expect((await call.post('/api/auth/change-password', { currentPassword: PASSWORD, newPassword: next }, { cookie })).status).toBe(204)
    expect(ended.mock.calls).toEqual([[[other]]])
    ended.mockClear()
    const { key } = await auth.createRecoveryLink('owner.one')
    expect((await call.post('/api/auth/recover', { key, password: PASSWORD })).status).toBe(204)
    expect(ended.mock.calls).toEqual([[[mine]]])
  })

  it('names the session that signed out, and nothing for a visitor', async () => {
    const { call, cookie, ended, ids } = await twoDevices(completedAuth)
    const [mine] = await ids()
    expect((await call.post('/api/auth/sign-out', undefined, { cookie })).status).toBe(204)
    expect(ended.mock.calls).toEqual([[[mine]]])
    await call.post('/api/auth/sign-out')
    expect(ended).toHaveBeenCalledTimes(1)
  })

  it('names the sessions that end when the second factor is turned on', async () => {
    const { call, cookie, ended, ids } = await twoDevices(completedAuth)
    const [mine] = await ids()
    await call.post(SIGN_IN, owner)
    const other = (await ids()).find((id) => id !== mine)
    const clock = authenticatorClock()
    const { secret, state } = (await call.post('/api/auth/totp/setup', {}, { cookie })).body
    expect((await call.post('/api/auth/totp', { state, code: clock.next(secret) }, { cookie })).status).toBe(200)
    expect(ended.mock.calls).toEqual([[[other]]])
  })

  it('names the sessions a removed second factor ends', async () => {
    const { call, cookie, ended, ids, code, recoveryCodes, db } = await twoDevices(secondFactorAuth)
    const [mine] = await ids()
    const step = await call.post(SIGN_IN, owner)
    const second = await call.post('/api/auth/sign-in/second-factor', { recoveryCode: recoveryCodes[0] }, { cookie: jar(step.cookies) })
    expect(second.status).toBe(200)
    const other = (await ids()).find((id) => id !== mine)
    ended.mockClear()
    await db.owner.pool.query('UPDATE core.session SET confirmed_at = now()')
    vi.setSystemTime(Date.now())
    await call.post('/api/auth/confirm', { password: PASSWORD, code: code() }, { cookie })
    expect((await call.post('/api/auth/totp/remove', undefined, { cookie })).status).toBe(204)
    expect(ended.mock.calls).toEqual([[[other]]])
  })

  it('is called after the commit, and not for what was rolled back', async () => {
    const seen: number[] = []
    const db = await database()
    const fail = { now: false }
    const { auth, call } = await completedAuth(db, {
      onSessionsEnded: async (ids) =>
        void seen.push((await db.owner.pool.query('SELECT FROM core.session WHERE id = ANY($1)', [ids])).rowCount!),
      previous: {
        savePassword: async () => {
          if (fail.now) throw new Error('the old table is gone')
        },
      },
    })
    const { key } = await auth.createRecoveryLink('owner.one')
    fail.now = true
    await expect(call.post('/api/auth/recover', { key, password: PASSWORD })).rejects.toThrow('the old table is gone')
    expect(seen).toEqual([])
    expect(await sessions(db)).toHaveLength(1)
    fail.now = false
    expect((await call.post('/api/auth/recover', { key, password: PASSWORD })).status).toBe(204)
    expect(seen).toEqual([0])
  })

  it('does not undo the work when the service fails to listen', async () => {
    const { call, cookie, warnings } = await completedAuth(await database(), {
      onSessionsEnded: () => {
        throw new Error('socket server is down')
      },
    })
    expect((await call.post('/api/auth/sign-out', undefined, { cookie })).status).toBe(204)
    expect(warnings.join('\n')).toContain('socket server is down')
  })
})

describe('endSessions', () => {
  it('ends the sessions of one person, old and new, and may keep one', async () => {
    const db = await database()
    const ended = vi.fn()
    const revokeAll = vi.fn()
    const { auth, call, done } = await completedAuth(db, {
      onSessionsEnded: ended,
      previous: { sessions: { ...oldLogin(new Map())!, revokeAll } },
    })
    await auth.createAdmin({ username: 'second', password: PASSWORD })
    await call.post(SIGN_IN, { login: 'second', password: PASSWORD })
    await call.post(SIGN_IN, owner)
    const userId: string = done.body.user.id
    const mine = (await db.owner.pool.query('SELECT id FROM core.session WHERE user_id = $1 ORDER BY created_at, id', [userId])).rows.map(
      (r) => r.id,
    )
    await auth.endSessions(userId, { keep: mine[0] })
    expect(ended.mock.calls).toEqual([[[mine[1]]]])
    expect(revokeAll).toHaveBeenCalledWith(expect.anything(), userId)
    await auth.endSessions(userId)
    expect(ended.mock.calls[1]).toEqual([[mine[0]]])
    expect(await sessions(db)).toHaveLength(1) // 다른 사람의 것
  })
})
