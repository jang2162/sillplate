/** CLI와 앱을 로그인한 브라우저에서 승인해 연결하는 길(ADR-0015). 프로그램에는 쿠키가 없고, 브라우저에는 세션이 있다. */
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { problems } from '@sillplate/http'
import { startPostgres } from '@sillplate/testing'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { AuthOptions } from '../src/auth.ts'
import type { ConnectOptions } from '../src/types.ts'
import * as store from '../src/store.ts'
import { SoftwarePasskey } from './authenticator.ts'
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
  singleDatabase,
  startAuth,
} from './helpers.ts'
import type { CallOptions, TestAuth, TestDb } from './helpers.ts'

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

const START = '/api/auth/connect/start'
const REVIEW = '/api/auth/connect/review'
const APPROVE = '/api/auth/connect/approve'
const DENY = '/api/auth/connect/deny'
const FINISH = '/api/auth/connect/finish'
const MINUTE = 60_000
const LOOPBACK = 'http://127.0.0.1:53121'

/** 토큰을 자기 표에 넣는 서비스. */
async function database(make = rolesDatabase): Promise<TestDb> {
  const db = await make(server.url)
  open.push(db)
  await db.owner.pool.query(
    'CREATE TABLE public.token (id uuid PRIMARY KEY, user_id uuid NOT NULL, name text NOT NULL, scope text NOT NULL)',
  )
  const login = new URL(db.url).username
  if (db.owner !== db) await db.owner.pool.query(`GRANT SELECT, INSERT ON public.token TO "${login}"`)
  return db
}
const tokens = async (db: TestDb) => (await db.owner.pool.query('SELECT user_id, name, scope FROM public.token ORDER BY name')).rows
const stored = async (db: TestDb) => (await db.owner.pool.query('SELECT id, identifier, value, expires_at FROM core.verification')).rows

const scopes = z.object({ scope: z.enum(['read', 'write']).default('write') }).prefault({})
const connect: ConnectOptions<typeof scopes> = {
  data: scopes,
  review: ({ data }) => ({ scope: data.scope }),
  issue: async (client, { user, name, data }) => {
    const token = randomUUID()
    await client.query('INSERT INTO public.token (id, user_id, name, scope) VALUES ($1, $2, $3, $4)', [token, user.id, name, data.scope])
    return { token }
  },
}
const options = { connect } as Partial<AuthOptions>

type Call = TestAuth['call']
type Program = { verifier: string; request: string; url: string; tag: string; code?: string }
/** CLI나 앱이 하는 일. `Origin`도 쿠키도 없다. */
const PROGRAM: CallOptions = { headers: { origin: '' }, remoteAddress: '198.51.100.7' }

async function begin(call: Call, input: Record<string, unknown> = {}): Promise<Program> {
  const verifier = randomBytes(32).toString('base64url')
  const verifierHash = createHash('sha256').update(verifier).digest('base64url')
  const reply = await call.post(START, { verifierHash, name: 'build-server', ...input }, PROGRAM)
  expect(reply).toMatchObject({ status: 200, cookies: [], body: { expiresIn: 600 } })
  return { verifier, ...reply.body }
}
const approve = async (call: Call, { request }: Pick<Program, 'request'>, cookie: string) => {
  const { user } = (await call.post(REVIEW, { request }, { cookie })).body
  return call.post(APPROVE, { request, userId: user?.id }, { cookie })
}
const finish = (call: Call, { verifier, request }: Pick<Program, 'request' | 'verifier'>, code: string) =>
  call.post(FINISH, { request, verifier, code }, PROGRAM)
const wrong = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0')
const signIn = async (call: Call, login = 'owner.one') => jar((await call.post('/api/auth/sign-in', { login, password: PASSWORD })).cookies)

const expired = { status: 401, cookies: [], body: { reason: 'connect_expired' } }
const invalid = { status: 401, cookies: [], body: { reason: 'connect_code_invalid' } }
const exhausted = { status: 401, cookies: [], body: { reason: 'connect_code_exhausted' } }

/** `app-sign-in.test.ts`의 것과 같다. 모두 같은 줄을 기다릴 때 놓는다. */
async function atOnce<T>(db: TestDb, calls: (() => Promise<T>)[]): Promise<T[]> {
  const holder = await db.owner.pool.connect()
  try {
    await holder.query('BEGIN')
    await holder.query('SELECT 1 FROM core.verification FOR UPDATE')
    const replies = Promise.all(calls.map((call) => call()))
    await vi.waitFor(async () => {
      const { rows } = await db.owner.pool.query(
        `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`,
      )
      expect(rows[0].n).toBe(calls.length)
    }, 5_000)
    await holder.query('COMMIT')
    return await replies
  } finally {
    holder.release()
  }
}

describe('connecting a program through a signed-in browser', () => {
  it.each([
    ['roles', rolesDatabase],
    ['single', singleDatabase],
  ])('gives the program what the service issued, and nothing else (%s database)', async (_mode, make) => {
    const db = await database(make)
    const { call, cookie, events, done } = await completedAuth(db, options)
    const user = done.body.user
    const program = await begin(call)
    expect(program.url).toBe(`${PUBLIC_URL}/connect#${program.request}`)
    expect(program.code).toBeUndefined()

    const shown = await call.post(REVIEW, { request: program.request }, { cookie })
    expect(shown).toMatchObject({ status: 200, headers: { 'Cache-Control': 'no-store' } })
    expect(shown.body).toEqual({ status: 'waiting', name: 'build-server', code: null, user, details: { scope: 'write' }, expiresIn: 600 })

    const approved = await approve(call, program, cookie)
    expect(approved).toMatchObject({ status: 200, body: { user, returnTo: null, tag: program.tag, expiresIn: 300 } })
    expect(approved.body.code).toMatch(/^\d{6}$/)
    expect(await tokens(db)).toEqual([])
    expect(events.at(-1)).toMatchObject({ action: 'auth.connect_approved', user: { username: 'owner.one' }, connection: 'build-server' })

    const [a, b] = [approved.body.code.slice(0, 3), approved.body.code.slice(3)]
    const finished = await finish(call, program, ` ${a} ${b} `)
    expect(finished).toMatchObject({ status: 200, cookies: [], headers: { 'Cache-Control': 'no-store' } })
    expect(finished.body).toEqual({ user, result: { token: expect.any(String) } })
    expect(await tokens(db)).toEqual([{ user_id: user.id, name: 'build-server', scope: 'write' }])
    expect(events.at(-1)).toMatchObject({ action: 'auth.connected', outcome: 'success', address: PROGRAM.remoteAddress })
    expect((await db.owner.pool.query('SELECT FROM core.session')).rowCount).toBe(1)
  })

  it('gives both screens the same code when the browser can hand the number over by itself', async () => {
    const { call, cookie } = await completedAuth(await database(), options)
    const program = await begin(call, { returnTo: LOOPBACK, data: { scope: 'read' } })
    expect(program.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/)
    const shown = (await call.post(REVIEW, { request: program.request }, { cookie })).body
    expect(shown).toMatchObject({ code: program.code, details: { scope: 'read' } })
    expect((await begin(call, { returnTo: LOOPBACK })).code).not.toBe(program.code)
    const approved = (await approve(call, program, cookie)).body
    expect(approved).toMatchObject({ returnTo: LOOPBACK, tag: program.tag })
    expect((await finish(call, program, approved.code)).status).toBe(200)
  })

  it.each(['http://127.0.0.1:1', 'http://127.0.0.1:65535', 'http://[::1]:53121', 'http://127.0.0.1:53121/'])(
    'accepts %s as the way back',
    async (returnTo) => {
      const { call, cookie } = await completedAuth(await database(), options)
      const program = await begin(call, { returnTo })
      expect((await approve(call, program, cookie)).body.returnTo).toBe(returnTo.replace(/\/$/, ''))
    },
  )

  it.each([
    'http://localhost:53121',
    'https://127.0.0.1:53121',
    'http://127.0.0.1',
    'http://127.0.0.1:0',
    'http://127.0.0.1:65536',
    'http://127.0.0.1:053121',
    'http://127.0.0.1:53121/cb',
    'http://127.0.0.1:53121/?a=1',
    'http://127.0.0.1:53121/#a',
    'http://user@127.0.0.1:53121',
    'http://user:pass@127.0.0.1:53121',
    'http://127.0.0.2:53121',
    'http://0.0.0.0:53121',
    'http://127.1:53121',
    'http://2130706433:53121',
    'http://[::ffff:127.0.0.1]:53121',
    'http://127.0.0.1.evil.example:53121',
    'http://127.0.0.1:53121@evil.example',
    'javascript:alert(1)',
    '//127.0.0.1:53121',
    '',
  ])('refuses %j as the way back', async (returnTo) => {
    const { call } = await completedAuth(await database(), options)
    const reply = await call.post(START, { verifierHash: 'a'.repeat(43), name: 'x', returnTo }, PROGRAM)
    expect(reply.status).toBe(400)
  })

  it('writes nothing for people who only ask', async () => {
    const db = await database()
    const { call, cookie } = await completedAuth(db, options)
    for (let i = 0; i < 3; i++) await call.post(REVIEW, { request: (await begin(call)).request }, { cookie })
    expect(await stored(db)).toEqual([])
  })

  it('exists only where the service turned it on', async () => {
    const { call, cookie } = await completedAuth(await database())
    for (const path of [START, REVIEW, APPROVE, DENY, FINISH]) expect((await call.post(path, {}, { cookie })).status).toBe(404)
  })

  it('works when each step reaches another server of the same database', async () => {
    const db = await database()
    const { call, cookie } = await completedAuth(db, options)
    const other = (await startAuth(db, options)).call
    const program = await begin(call)
    const { code } = (await approve(other, program, cookie)).body
    expect(await finish(call, program, wrong(code))).toMatchObject(invalid)
    expect((await finish(other, program, code)).status).toBe(200)
    expect(await finish(call, program, code)).toMatchObject(expired)
  })

  it('fits the address in two lines of a terminal', async () => {
    const { call } = await completedAuth(await database(), options)
    const cli = await begin(call, { name: 'minas-macbook-pro', returnTo: LOOPBACK })
    expect(cli.url.length).toBeLessThanOrEqual(160)
    // 프로젝트 번호(UUID)를 싣는 서비스. 적은 글자가 아니라 16바이트로 싣는다.
    const db = await database()
    const project = { ...connect, data: z.uuid(), review: undefined, issue: async () => ({}) }
    const wide = await completedAuth(db, { connect: project } as Partial<AuthOptions>)
    const program = await begin(wide.call, { name: 'build-server', data: randomUUID() })
    expect(program.request.length).toBeLessThanOrEqual(134)
  })
})

describe('what the screen can ask again', () => {
  const review = async (call: Call, { request }: Pick<Program, 'request'>, cookie: string) => call.post(REVIEW, { request }, { cookie })

  it('is how long the number still works, even after the time to approve is over', async () => {
    const { advance } = authenticatorClock()
    const { call, cookie } = await completedAuth(await database(), options)
    const program = await begin(call)
    advance(9 * MINUTE)
    const { code } = (await approve(call, program, cookie)).body
    expect((await review(call, program, cookie)).body).toMatchObject({ status: 'approved', expiresIn: 300 })
    advance(3 * MINUTE)
    expect((await review(call, program, cookie)).body).toMatchObject({ status: 'approved', expiresIn: 120 })
    expect((await finish(call, program, code)).status).toBe(200)
    // 끝난 것은 기한이 지나도 끝났다고 답한다. 「기한이 지났다」고 하면 연결되지 않은 줄 안다.
    expect((await review(call, program, cookie)).body).toMatchObject({ status: 'connected' })
  })

  it('is over when the number ran out after the time to approve', async () => {
    const { advance } = authenticatorClock()
    const { call, cookie } = await completedAuth(await database(), options)
    const program = await begin(call)
    await approve(call, program, cookie)
    advance(5 * MINUTE)
    expect((await review(call, program, cookie)).body).toMatchObject({ status: 'waiting', expiresIn: 300 })
    advance(5 * MINUTE)
    expect(await review(call, program, cookie)).toMatchObject(expired)
  })

  it('says a number is out only in the session that got it', async () => {
    const { call, cookie } = await completedAuth(await database(), options)
    const program = await begin(call)
    await approve(call, program, cookie)
    expect((await review(call, program, cookie)).body.status).toBe('approved')
    expect((await review(call, program, await signIn(call))).body.status).toBe('waiting')
  })

  it('keeps the code of the terminal, so that the screen always knows which way the number goes', async () => {
    const { call, cookie } = await completedAuth(await database(), options)
    const program = await begin(call, { returnTo: LOOPBACK })
    await approve(call, program, cookie)
    expect((await review(call, program, cookie)).body).toMatchObject({ status: 'approved', code: program.code })
  })
})

describe('who can approve', () => {
  it('is a signed-in person on a page of this server', async () => {
    const db = await database()
    const { call, cookie } = await completedAuth(db, options)
    const { request } = await begin(call)
    for (const path of [REVIEW, APPROVE, DENY]) {
      expect(await call.post(path, { request, userId: randomUUID() })).toMatchObject({ status: 401, body: { code: 'unauthenticated' } })
      const foreign = { cookie, headers: { origin: 'https://evil.example' } }
      expect(await call.post(path, { request }, foreign)).toMatchObject({ status: 403, body: { reason: 'cross_origin' } })
      const framed = { cookie, headers: { 'sec-fetch-site': 'same-site' } }
      expect(await call.post(path, { request }, framed)).toMatchObject({ status: 403, body: { reason: 'cross_origin' } })
      expect((await call.get(path, { cookie })).status).toBe(404)
      const plain = { cookie, headers: { origin: 'http://stamp.example.com' } }
      expect((await call.post(path, { request, userId: randomUUID() }, plain)).status).toBe(403)
    }
    expect(await stored(db)).toEqual([])
  })

  it('must still be the person the page showed', async () => {
    const db = await database()
    const { auth, call, cookie, done } = await completedAuth(db, options)
    await auth.createAdmin({ username: 'second', password: PASSWORD })
    const program = await begin(call)
    await call.post(REVIEW, { request: program.request }, { cookie })
    const other = await signIn(call, 'second') // 다른 탭에서 다른 사람으로 로그인했다.
    const shown = { request: program.request, userId: done.body.user.id }
    expect(await call.post(APPROVE, shown, { cookie: other })).toMatchObject({ status: 409, body: { reason: 'account_changed' } })
    expect(await call.post(APPROVE, { request: program.request }, { cookie: other })).toMatchObject({ status: 400 })
    expect(await stored(db)).toEqual([])
  })

  it('must be someone the service lets connect this, when it is shown and when it is approved', async () => {
    const db = await database()
    let allowed = false
    const review = () => {
      if (!allowed) throw problems.permissionDenied({ reason: 'not_a_member', detail: 'Not a member.', userMessage: '멤버가 아닙니다.' })
      return { project: '주문 화면' }
    }
    const { call, cookie, done } = await completedAuth(db, { connect: { ...connect, review } } as Partial<AuthOptions>)
    const { request } = await begin(call)
    const denied = { status: 403, body: { reason: 'not_a_member', userMessage: '멤버가 아닙니다.' } }
    expect(await call.post(REVIEW, { request }, { cookie })).toMatchObject(denied)
    allowed = true
    expect((await call.post(REVIEW, { request }, { cookie })).body.details).toEqual({ project: '주문 화면' })
    allowed = false
    expect(await call.post(APPROVE, { request, userId: done.body.user.id }, { cookie })).toMatchObject(denied)
    expect(await stored(db)).toEqual([])
  })

  it('confirms who they are again only where the service asks for it, and not right after signing in', async () => {
    const db = await database()
    const strict = { connect: { ...connect, confirm: true } } as Partial<AuthOptions>
    const { call, cookie } = await completedAuth(db, strict)
    expect((await approve(call, await begin(call), cookie)).status).toBe(200)

    await db.owner.pool.query("UPDATE core.session SET confirmed_at = now() - interval '11 minutes'")
    const program = await begin(call)
    expect(await approve(call, program, cookie)).toMatchObject({ status: 403, body: { reason: 'confirmation_required' } })
    expect((await call.post('/api/auth/confirm', { password: PASSWORD }, { cookie })).status).toBe(204)
    const { code } = (await approve(call, program, cookie)).body
    expect((await finish(call, program, code)).status).toBe(200)

    await db.owner.pool.query("UPDATE core.session SET confirmed_at = now() - interval '11 minutes'")
    const loose = (await startAuth(db, options)).call
    expect((await approve(loose, await begin(loose), cookie)).status).toBe(200)
  })
})

describe('the number', () => {
  it('is useless without the secret of the program, and guessing without it costs nothing', async () => {
    const { call, cookie } = await completedAuth(await database(), options)
    const program = await begin(call)
    const { code } = (await approve(call, program, cookie)).body
    const thief = { request: program.request, verifier: randomBytes(32).toString('base64url') }
    for (let i = 0; i < 7; i++) expect(await finish(call, thief, code)).toMatchObject(expired)
    expect((await finish(call, program, code)).status).toBe(200)
  })

  it('stops after five wrong tries, and approving again does not give five more', async () => {
    const { call, cookie, events } = await completedAuth(await database(), options)
    const program = await begin(call)
    let { code } = (await approve(call, program, cookie)).body
    for (let i = 0; i < 3; i++) expect(await finish(call, program, wrong(code))).toMatchObject(invalid)
    expect(events.at(-1)).toMatchObject({ action: 'auth.connect_failed', outcome: 'failure', user: { username: 'owner.one' } })
    code = (await approve(call, program, cookie)).body.code
    expect(await finish(call, program, wrong(code))).toMatchObject(invalid)
    expect(await finish(call, program, wrong(code))).toMatchObject(exhausted)
    expect(await finish(call, program, code)).toMatchObject(exhausted)
    expect(await approve(call, program, cookie)).toMatchObject(exhausted)
  })

  it('does not count what is not a number, nor a try before anybody approved', async () => {
    const { call, cookie } = await completedAuth(await database(), options)
    const program = await begin(call)
    for (let i = 0; i < 6; i++) expect(await finish(call, program, '000000')).toMatchObject(invalid)
    const { code } = (await approve(call, program, cookie)).body
    for (const typo of ['', '12345', '1234567', 'abcdef', '１２３４５６']) expect(await finish(call, program, typo)).toMatchObject(invalid)
    expect((await finish(call, program, code)).status).toBe(200)
  })

  it('works once, even for two tries at the same moment', async () => {
    const db = await database()
    const { call, cookie } = await completedAuth(db, options)
    const program = await begin(call)
    const { code } = (await approve(call, program, cookie)).body
    const replies = await atOnce(
      db,
      Array.from({ length: 3 }, () => () => finish(call, program, code)),
    )
    expect(replies.map((r) => r.status).sort((a, b) => a - b)).toEqual([200, 401, 401])
    expect(await tokens(db)).toHaveLength(1)
    expect(await approve(call, program, cookie)).toMatchObject(expired)
    expect((await call.post(REVIEW, { request: program.request }, { cookie })).body).toMatchObject({ status: 'connected', code: null })
  })

  it('counts wrong tries sent at the same moment one by one', async () => {
    const db = await database()
    const { call, cookie } = await completedAuth(db, options)
    const program = await begin(call)
    const { code } = (await approve(call, program, cookie)).body
    await atOnce(
      db,
      Array.from({ length: 4 }, () => () => finish(call, program, wrong(code))),
    )
    expect(await finish(call, program, wrong(code))).toMatchObject(exhausted)
  })

  it('lasts five minutes from the approval, and the request ten minutes until it', async () => {
    const db = await database()
    const { call, cookie } = await completedAuth(db, options)
    const clock = authenticatorClock()
    const late = await begin(call)
    clock.advance(9 * MINUTE + 50_000)
    const shown = await call.post(REVIEW, { request: late.request }, { cookie })
    expect(shown.body.expiresIn).toBe(10)
    const approved = await approve(call, late, cookie)
    expect(approved.body.expiresIn).toBe(300)
    clock.advance(4 * MINUTE + 50_000)
    expect((await finish(call, late, approved.body.code)).status).toBe(200)

    const slow = await begin(call)
    const { code } = (await approve(call, slow, cookie)).body
    clock.advance(5 * MINUTE)
    expect(await finish(call, slow, code)).toMatchObject(expired)
    // 아직 10분 안이라 다시 승인할 수 있다.
    const again = (await approve(call, slow, cookie)).body
    expect((await finish(call, slow, again.code)).status).toBe(200)

    const never = await begin(call)
    clock.advance(10 * MINUTE)
    for (const path of [REVIEW, APPROVE, DENY]) {
      expect(await call.post(path, { request: never.request, userId: randomUUID() }, { cookie })).toMatchObject(expired)
    }
  })

  it('cannot be used again by approving again after the first number ran out', async () => {
    const { call, cookie } = await completedAuth(await database(), options)
    const clock = authenticatorClock()
    const program = await begin(call)
    const { code } = (await approve(call, program, cookie)).body
    await finish(call, program, code)
    clock.advance(6 * MINUTE)
    expect(await approve(call, program, cookie)).toMatchObject(expired)
  })

  it('goes back to waiting when the service could not issue, without giving tries back', async () => {
    const db = await database()
    let broken = true
    const issue: ConnectOptions<typeof scopes>['issue'] = async (client, ask) => {
      const issued = await connect.issue(client, ask)
      if (broken) throw new Error('disk full')
      return issued
    }
    const { call, cookie } = await completedAuth(db, { connect: { ...connect, issue } } as Partial<AuthOptions>)
    const program = await begin(call)
    const { code } = (await approve(call, program, cookie)).body
    for (let i = 0; i < 3; i++) await finish(call, program, wrong(code))
    await expect(finish(call, program, code)).rejects.toThrow('disk full')
    expect(await tokens(db)).toEqual([])
    expect(await finish(call, program, wrong(code))).toMatchObject(invalid)
    broken = false
    expect((await finish(call, program, code)).status).toBe(200)
    expect(await tokens(db)).toHaveLength(1)
  })

  it('goes back to waiting when the service refuses at the last moment', async () => {
    const db = await database()
    const issue = () => Promise.reject(problems.permissionDenied({ reason: 'not_a_member', detail: 'Not a member.' }))
    const { call, cookie } = await completedAuth(db, { connect: { ...connect, issue } } as Partial<AuthOptions>)
    const program = await begin(call)
    const { code } = (await approve(call, program, cookie)).body
    for (let i = 0; i < 2; i++) expect(await finish(call, program, code)).toMatchObject({ status: 403, body: { reason: 'not_a_member' } })
  })
})

describe('an approval ends', () => {
  const approved = async (extra: Partial<AuthOptions> = {}) => {
    const db = await database()
    const started = await completedAuth(db, { ...options, ...extra })
    const cookie = await signIn(started.call)
    const program = await begin(started.call)
    const { code } = (await approve(started.call, program, cookie)).body
    return { db, ...started, approver: cookie, program, code: code as string, userId: started.done.body.user.id as string }
  }
  const dead = async ({ db, call, program, code }: Awaited<ReturnType<typeof approved>>) => {
    expect(await finish(call, program, code)).toMatchObject(expired)
    expect(await tokens(db)).toEqual([])
  }

  it('when the browser that approved signs out', async () => {
    const a = await approved()
    await a.call.post('/api/auth/sign-out', {}, { cookie: a.approver })
    await dead(a)
  })

  it('when that session is ended from elsewhere', async () => {
    const a = await approved()
    await a.auth.endSessions(a.userId)
    await dead(a)
  })

  it('but not when another session of the same person ends', async () => {
    const a = await approved()
    await a.call.post('/api/auth/sign-out', {}, { cookie: a.cookie })
    expect((await finish(a.call, a.program, a.code)).status).toBe(200)
  })

  it('when the password changes, even from the browser that approved', async () => {
    const a = await approved()
    const change = { currentPassword: PASSWORD, newPassword: 'another long passphrase' }
    expect((await a.call.post('/api/auth/change-password', change, { cookie: a.approver })).status).toBe(204)
    await dead(a)
  })

  it('when the account is blocked, before its sessions are ended', async () => {
    let blocked = false
    const a = await approved({ blockSignIn: async () => (blocked ? { userMessage: '비활성화된 계정입니다.' } : null) })
    blocked = true
    expect(await finish(a.call, a.program, wrong(a.code))).toMatchObject(invalid) // 숫자를 맞히기 전에는 막힌 줄 모른다.
    expect(await finish(a.call, a.program, a.code)).toMatchObject({ status: 403, body: { reason: 'account_blocked' } })
    expect(a.events.at(-1)).toMatchObject({ action: 'auth.connect_failed', outcome: 'denied', user: { username: 'owner.one' } })
    expect(await approve(a.call, a.program, a.approver)).toMatchObject({ status: 403, body: { reason: 'account_blocked' } })
    expect(await tokens(a.db)).toEqual([])
  })

  it('when the server starts to require a second factor this session never passed', async () => {
    const a = await approved({ secondFactor: SECOND_FACTOR })
    await silentAuth(a.db, { secondFactor: SECOND_FACTOR }).setSignInPolicy('password_and_second_factor')
    await dead(a)
  })

  it('when somebody denies it', async () => {
    const a = await approved()
    const denied = await a.call.post(DENY, { request: a.program.request }, { cookie: a.approver })
    expect(denied).toMatchObject({ status: 200, body: { tag: a.program.tag, returnTo: null } })
    expect(a.events.at(-1)).toMatchObject({ action: 'auth.connect_denied', connection: 'build-server' })
    await dead(a)
    expect(await approve(a.call, a.program, a.approver)).toMatchObject(expired)
    expect((await a.call.post(REVIEW, { request: a.program.request }, { cookie: a.approver })).body.status).toBe('denied')
  })

  it('and signing out waits for a token that is being issued, so none appears afterwards', async () => {
    const reached = Promise.withResolvers<void>()
    const go = Promise.withResolvers<void>()
    const issue: ConnectOptions<typeof scopes>['issue'] = async (client, ask) => {
      reached.resolve()
      await go.promise
      return connect.issue(client, ask)
    }
    const a = await approved({ connect: { ...connect, issue } } as Partial<AuthOptions>)
    const order: string[] = []
    const finishing = finish(a.call, a.program, a.code).then((reply) => (order.push('issued'), reply))
    await reached.promise
    const out = a.call.post('/api/auth/sign-out', {}, { cookie: a.approver }).then(() => order.push('signed out'))
    await vi.waitFor(async () => {
      const { rows } = await a.db.owner.pool.query(
        `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`,
      )
      expect(rows[0].n).toBe(1)
    })
    go.resolve()
    expect((await finishing).status).toBe(200)
    await out
    expect(order).toEqual(['issued', 'signed out'])
  })
})

describe('the link', () => {
  it('cannot be changed, and one server does not read the link of another', async () => {
    const db = await database()
    const { call, cookie } = await completedAuth(db, options)
    const { request } = await begin(call)
    const bytes = Buffer.from(request, 'base64url')
    for (let i = 0; i < bytes.length; i++) {
      const changed = Buffer.from(bytes)
      changed[i]! ^= 1
      expect(await call.post(REVIEW, { request: changed.toString('base64url') }, { cookie })).toMatchObject(expired)
    }
    for (const bad of ['', 'x', `${request}A`, request.slice(0, -4), `${request}=`, `.${request}`]) {
      expect(await call.post(REVIEW, { request: bad }, { cookie })).toMatchObject(expired)
    }
    const other = await startAuth(db, options, { AUTH_SECRET: 'another-secret-another-secret-another' })
    const foreign = await begin(other.call)
    expect(await call.post(REVIEW, { request: foreign.request }, { cookie })).toMatchObject(expired)
  })

  it('carries a name that cannot pretend to be something else on the screen', async () => {
    const { call, cookie } = await completedAuth(await database(), options)
    const shown = async (name: string) => {
      const reply = await call.post(START, { verifierHash: 'a'.repeat(43), name }, PROGRAM)
      return (await call.post(REVIEW, { request: reply.body.request }, { cookie })).body.name
    }
    expect(await shown('  미나의\n 맥북\t')).toBe('미나의 맥북')
    expect(await shown('safe\u202Eevil\u200B\u0000')).toBe('safeevil')
    expect(await shown('\u202E\u200B')).toBe('')
    expect(await shown('👩‍💻'.repeat(30))).toMatch(/^(👩|💻){1,40}$/u)
    expect([...(await shown('가'.repeat(200)))]).toHaveLength(40)
  })

  it('carries any data the service accepts, ids included, and refuses the rest', async () => {
    const db = await database()
    const seen: unknown[] = []
    const data = z.object({ project: z.uuid(), more: z.array(z.string()).default([]), note: z.string().max(100).optional() })
    const custom = { ...connect, data, review: ({ data }: { data: unknown }) => (seen.push(data), data), issue: async () => ({}) }
    const { call, cookie } = await completedAuth(db, { connect: custom } as unknown as Partial<AuthOptions>)
    const project = '01234567-0001-7000-8000-00000001ffff' // 바이트로 줄이면 구분에 쓰는 값이 섞여 나온다.
    for (const given of [{ project }, { project, more: [project, 'a', '"', '\\u0001'], note: '한글 ✓ \u0001' }]) {
      const { request } = await begin(call, { data: given })
      const { details } = (await call.post(REVIEW, { request }, { cookie })).body
      expect(details).toEqual({ more: [], ...given })
    }
    for (const bad of [undefined, {}, { project: 'x' }, { project, note: 'x'.repeat(101) }]) {
      const reply = await call.post(START, { verifierHash: 'a'.repeat(43), name: 'x', data: bad }, PROGRAM)
      expect(reply).toMatchObject({ status: 400, body: { code: 'validation_failed' } })
    }
  })

  it.each(['', 'short', 'x'.repeat(44), randomBytes(32).toString('base64')])('refuses %j as the hash of a secret', async (verifierHash) => {
    const { call } = await completedAuth(await database(), options)
    expect((await call.post(START, { verifierHash, name: 'x' }, PROGRAM)).status).toBe(400)
  })

  it('leaves no number and no secret in the database, the events or the queries', async () => {
    const db = await database()
    const { call, cookie, events } = await completedAuth(db, options)
    const queries = recordQueries()
    const program = await begin(call)
    const { code } = (await approve(call, program, cookie)).body
    await finish(call, program, wrong(code))
    await finish(call, program, code)
    const written = [...queries(), ...(await stored(db)).map((row) => JSON.stringify(row)), JSON.stringify(events)].join('\n')
    expect(written).toContain('connect') // 헛돌지 않았는지 본다.
    for (const secret of [program.verifier, program.request]) expect(written).not.toContain(secret)
    // 여섯 자리는 다른 숫자에 우연히 들 수 있어 낱말로 본다.
    expect(written).not.toMatch(new RegExp(`(?<![0-9a-f.])${code}(?![0-9a-f])`))
  })
})

describe('a program on another origin', () => {
  it('may start and finish, since neither uses a cookie', async () => {
    const { call, cookie } = await completedAuth(await database(), options)
    const from = { headers: { origin: 'tauri://localhost', 'sec-fetch-site': 'cross-site' } }
    const verifier = randomBytes(32).toString('base64url')
    const verifierHash = createHash('sha256').update(verifier).digest('base64url')
    const started = await call.post(START, { verifierHash, name: '앱' }, from)
    expect(started.status).toBe(200)
    const { code } = (await approve(call, started.body, cookie)).body
    expect((await call.post(FINISH, { request: started.body.request, verifier, code }, from)).status).toBe(200)
  })

  it('is refused when a trusted proxy says the secret came over http', async () => {
    const { call } = await completedAuth(await database(), options, { TRUST_PROXY: 'uniquelocal' })
    const through = (proto: string, remoteAddress = '10.0.0.2') => ({
      headers: { origin: '', 'x-forwarded-proto': proto, 'x-forwarded-for': '198.51.100.7' },
      remoteAddress,
    })
    const body = { verifierHash: 'a'.repeat(43), name: 'x' }
    for (const path of [START, FINISH]) {
      expect(await call.post(path, body, through('http'))).toMatchObject({ status: 403, body: { reason: 'https_required' } })
    }
    expect((await call.post(START, body, through('https'))).status).toBe(200)
    expect((await call.post(START, body, through('http', '203.0.113.5'))).status).toBe(200) // 믿지 않는 쪽의 말은 듣지 않는다.
  })
})

describe('connecting and signing in to an app', () => {
  it('do not accept each other, neither the request nor the number nor the row', async () => {
    const db = await database()
    const both = { ...options, appSignIn: true, secondFactor: SECOND_FACTOR }
    const { call, cookie, done } = await completedAuth(db, both)
    const key = new SoftwarePasskey(PUBLIC_URL)
    const added = (await call.post('/api/auth/passkeys/options', {}, { cookie })).body
    await call.post('/api/auth/passkeys', { state: added.state, response: key.register(added.options), name: 'Mac' }, { cookie })

    const verifier = randomBytes(32).toString('base64url')
    const verifierHash = createHash('sha256').update(verifier).digest('base64url')
    const app = (await call.post('/api/auth/app-sign-in/start', { verifierHash })).body
    const asked = (await call.post('/api/auth/app-sign-in/options', { request: app.request })).body
    const appApproval = { request: app.request, state: asked.state, response: key.signIn(asked.options) }
    const appCode = (await call.post('/api/auth/app-sign-in/approve', appApproval)).body.code
    const program = (await call.post(START, { verifierHash, name: 'x' }, PROGRAM)).body
    const { code } = (await approve(call, program, cookie)).body

    // 비밀값이 같고 둘 다 승인됐어도 서로의 자리에서 통하지 않는다.
    for (const number of [appCode, code]) {
      expect(await finish(call, { request: app.request, verifier }, number)).toMatchObject(expired)
      const crossed = { request: program.request, verifier, code: number }
      expect(await call.post('/api/auth/app-sign-in/finish', crossed)).toMatchObject({
        status: 401,
        body: { reason: 'app_sign_in_expired' },
      })
    }
    expect(await call.post(REVIEW, { request: app.request }, { cookie })).toMatchObject(expired)
    expect(await call.post(APPROVE, { request: app.request, userId: done.body.user.id }, { cookie })).toMatchObject(expired)
    expect((await call.post('/api/auth/app-sign-in/options', { request: program.request })).status).toBe(401)

    const rows = await stored(db)
    expect(rows.map((row) => row.identifier).sort()).toEqual(['app-sign-in', 'connect'])
    await store.inTransaction(db.pool, async (client) => {
      for (const { id, identifier } of rows) {
        const other = identifier === 'connect' ? 'app-sign-in' : 'connect'
        expect(await store.lockRequest(client, identifier, id)).not.toBeNull()
        expect(await store.lockRequest(client, other, id)).toBeNull()
      }
    })
    expect((await finish(call, { request: program.request, verifier }, code)).status).toBe(200)
  })
})

describe('the old way, with only a password', () => {
  const request = (headers: Record<string, string> = {}, remoteAddress = '198.51.100.7') => ({
    method: 'POST',
    path: '/api/cli/token',
    headers: { host: 'stamp.example.com', ...headers },
    remoteAddress,
  })

  it('still names a person who has no second factor, without opening a session', async () => {
    const db = await database()
    const { auth, done, events } = await completedAuth(db, options)
    const person = await auth.passwordAlone(request(), { login: ' Owner.One ', password: PASSWORD })
    expect(person).toEqual(done.body.user)
    expect((await db.owner.pool.query('SELECT FROM core.session')).rowCount).toBe(1)
    expect(events.at(-1)).toMatchObject({ action: 'auth.login_succeeded', method: 'password' })
    // 앱은 다른 출처에서 온다.
    const app = request({ origin: 'tauri://localhost', 'sec-fetch-site': 'cross-site' })
    expect(await auth.passwordAlone(app, { login: 'owner.one', password: PASSWORD })).toEqual(done.body.user)
  })

  it('refuses a person with a second factor, and one who has yet to enroll, each with its own reason', async () => {
    const on = await secondFactorAuth(await database())
    await expect(on.auth.passwordAlone(request(), { login: 'owner.one', password: PASSWORD })).rejects.toMatchObject({
      status: 403,
      reason: 'second_factor_required',
    })
    expect(on.events.at(-1)).toMatchObject({ action: 'auth.mfa_requested' })

    const db = await database()
    const later = await completedAuth(db, { secondFactor: SECOND_FACTOR })
    await silentAuth(db, { secondFactor: SECOND_FACTOR }).setSignInPolicy('password_and_second_factor') // 다른 프로세스의 명령
    await expect(later.auth.passwordAlone(request(), { login: 'owner.one', password: PASSWORD })).rejects.toMatchObject({
      status: 403,
      reason: 'second_factor_setup_required',
    })
  })

  it('tells only the person who knows the password, and counts with sign-ins', async () => {
    const { auth, call } = await secondFactorAuth(await database())
    const attempt = (password: string) => auth.passwordAlone(request(), { login: 'owner.one', password })
    for (let i = 0; i < 9; i++) await expect(attempt('nope')).rejects.toMatchObject({ status: 401, reason: 'invalid_credentials' })
    await expect(auth.passwordAlone(request(), { login: 'nobody', password: PASSWORD })).rejects.toMatchObject({
      reason: 'invalid_credentials',
    })
    const reply = await call.post('/api/auth/sign-in', { login: 'owner.one', password: 'nope' }, { remoteAddress: '198.51.100.7' })
    expect(reply.status).toBe(401)
    await expect(attempt(PASSWORD)).rejects.toMatchObject({ status: 429 })
  })

  it('refuses a blocked account, and a password a trusted proxy saw over http', async () => {
    let blocked = false
    const blockSignIn = async () => (blocked ? {} : null)
    const { auth } = await completedAuth(await database(), { blockSignIn }, { TRUST_PROXY: 'uniquelocal' })
    blocked = true
    await expect(auth.passwordAlone(request(), { login: 'owner.one', password: PASSWORD })).rejects.toMatchObject({
      reason: 'account_blocked',
    })
    const plain = request({ 'x-forwarded-proto': 'http' }, '10.0.0.2')
    await expect(auth.passwordAlone(plain, { login: 'owner.one', password: PASSWORD })).rejects.toMatchObject({ reason: 'https_required' })
  })
})
