/** 패스키를 쓸 수 없는 앱이 브라우저에서 확인받아 로그인하는 길(ADR-0014). 앱과 브라우저는 서로 다른 쿠키 통이다. */
import { createHash, randomBytes } from 'node:crypto'
import { startPostgres } from '@sillplate/testing'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { AuthOptions } from '../src/auth.ts'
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
  singleDatabase,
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

async function database(make = rolesDatabase): Promise<TestDb> {
  const db = await make(server.url)
  open.push(db)
  return db
}

const START = '/api/auth/app-sign-in/start'
const OPTIONS = '/api/auth/app-sign-in/options'
const APPROVE = '/api/auth/app-sign-in/approve'
const FINISH = '/api/auth/app-sign-in/finish'
const SESSION = '/api/auth/session'
const SIGN_IN = '/api/auth/sign-in'
const PASSKEY_OPTIONS = '/api/auth/passkeys/sign-in/options'
const PASSKEY_SIGN_IN = '/api/auth/passkeys/sign-in'
const MINUTE = 60_000

type Call = TestAuth['call']
type App = { verifier: string; request: string; tag: string }

/** 앱이 하는 일: 비밀값을 만들고 그 해시로 요청을 받는다. */
async function begin(call: Call): Promise<App> {
  const verifier = randomBytes(32).toString('base64url')
  const verifierHash = createHash('sha256').update(verifier).digest('base64url')
  const reply = await call.post(START, { verifierHash })
  expect(reply).toMatchObject({ status: 200, cookies: [], body: { expiresIn: 300 } })
  return { verifier, request: reply.body.request, tag: reply.body.tag }
}

/** 브라우저가 하는 일: 그 요청을 위한 패스키 서명을 새로 받아 승인한다. */
async function approve(call: Call, { request }: Pick<App, 'request'>, key: SoftwarePasskey, opts?: CallOptions): Promise<Reply> {
  const asked = await call.post(OPTIONS, { request }, opts)
  if (asked.status !== 200) return asked
  return call.post(APPROVE, { request, state: asked.body.state, response: key.signIn(asked.body.options) }, opts)
}

const finish = (call: Call, { verifier, request }: App, code: string, opts?: CallOptions) =>
  call.post(FINISH, { request, verifier, code }, opts)

/** 맞지 않는 숫자. */
const wrong = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0')

async function addPasskey(call: Call, cookie: string): Promise<SoftwarePasskey> {
  const key = new SoftwarePasskey(PUBLIC_URL)
  const { options, state } = (await call.post('/api/auth/passkeys/options', {}, { cookie })).body
  const reply = await call.post('/api/auth/passkeys', { state, response: key.register(options), name: 'Mac' }, { cookie })
  expect(reply.status).toBe(200)
  return key
}

/** 첫 설정을 마치고 `owner.one`이 패스키를 등록한 서버. */
async function ready(db: TestDb, extra: Partial<AuthOptions> = {}) {
  const started = await completedAuth(db, { secondFactor: SECOND_FACTOR, appSignIn: true, ...extra })
  return { ...started, key: await addPasskey(started.call, started.cookie) }
}

/** 두 번째 사람과 그 사람의 패스키. */
async function another({ auth, call }: Pick<TestAuth, 'auth' | 'call'>, username = 'second') {
  await auth.createAdmin({ username, password: PASSWORD })
  const cookie = jar((await call.post(SIGN_IN, { login: username, password: PASSWORD })).cookies)
  return { cookie, key: await addPasskey(call, cookie) }
}

/** 정말 동시에 부딪히게 한다. 줄을 밖에서 잡아 두고, 모두 그 줄을 기다릴 때 놓는다. 그냥 함께 보내면 차례로 끝나 버린다. */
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

const sessions = async (db: TestDb) => (await db.owner.pool.query('SELECT count(*)::int AS n FROM core.session')).rows[0].n as number
const stored = async (db: TestDb) => (await db.owner.pool.query('SELECT identifier, value, expires_at FROM core.verification')).rows
const expired = { status: 401, cookies: [], body: { reason: 'app_sign_in_expired' } }
const invalid = { status: 401, cookies: [], body: { reason: 'app_code_invalid' } }
const exhausted = { status: 401, cookies: [], body: { reason: 'app_code_exhausted' } }

describe('signing in to an app through the browser', () => {
  it.each([
    ['roles', rolesDatabase],
    ['single', singleDatabase],
  ])('signs the app in, and only the app (%s database)', async (_mode, make) => {
    const db = await database(make)
    const { call, key, events } = await ready(db)
    const before = await sessions(db)

    const app = await begin(call)
    const approved = await approve(call, app, key)
    expect(approved).toMatchObject({ status: 200, body: { tag: app.tag, user: { username: 'owner.one' } } })
    expect(approved.body.code).toMatch(/^\d{6}$/)
    expect(approved.headers['Cache-Control']).toBe('no-store')
    // 브라우저에는 아무것도 생기지 않는다.
    expect(approved.cookies).toEqual([])
    expect(await sessions(db)).toBe(before)

    const done = await finish(call, app, approved.body.code)
    expect(done).toMatchObject({ status: 200, body: { status: 'signed_in', user: { username: 'owner.one' } } })
    expect((await call.get(SESSION, { cookie: jar(done.cookies) })).body.user.username).toBe('owner.one')
    expect(await sessions(db)).toBe(before + 1)
    expect(events.at(-1)).toMatchObject({ action: 'auth.login_succeeded', method: 'passkey', throughBrowser: true })
  })

  it('takes the number with spaces, the way people copy it', async () => {
    const { call, key } = await ready(await database())
    const app = await begin(call)
    const { code } = (await approve(call, app, key)).body
    expect((await finish(call, app, ` ${code.slice(0, 3)} ${code.slice(3)} `)).status).toBe(200)
  })

  it('works when each step reaches another server of the same database', async () => {
    const db = await database()
    const first = await ready(db)
    const second = await startAuth(db, { secondFactor: SECOND_FACTOR, appSignIn: true })
    const app = await begin(first.call)
    const { code } = (await approve(second.call, app, first.key)).body
    expect((await finish(first.call, app, wrong(code))).body.reason).toBe('app_code_invalid')
    expect((await finish(second.call, app, code)).status).toBe(200)
    expect(await finish(first.call, app, code)).toMatchObject(expired)
  })

  it('exists only where the service turned it on', async () => {
    const { call } = await completedAuth(await database(), { secondFactor: SECOND_FACTOR })
    for (const path of [START, OPTIONS, APPROVE, FINISH]) expect((await call.post(path, {})).status).toBe(404)
  })

  it('writes nothing for people who only ask', async () => {
    const db = await database()
    const { call } = await ready(db)
    for (let i = 0; i < 5; i++) {
      const { request } = await begin(call)
      expect((await call.post(OPTIONS, { request })).status).toBe(200)
    }
    expect(await stored(db)).toEqual([])
  })

  it.each(['', 'short', 'x'.repeat(44), randomBytes(32).toString('base64')])('refuses %j as the hash of a secret', async (verifierHash) => {
    const { call } = await ready(await database())
    expect((await call.post(START, { verifierHash })).status).toBe(400)
  })
})

describe('what proves the person', () => {
  it('is a new signature for this very request, however the browser is signed in', async () => {
    const db = await database()
    const { call, key, cookie } = await ready(db)
    const byPassword = jar((await call.post(SIGN_IN, { login: 'owner.one', password: PASSWORD })).cookies)
    const ordinary = (await call.post(PASSKEY_OPTIONS)).body
    const byPasskey = jar((await call.post(PASSKEY_SIGN_IN, { state: ordinary.state, response: key.signIn(ordinary.options) })).cookies)
    const { request } = await begin(call)
    for (const signedIn of [cookie, byPassword, byPasskey]) {
      expect((await call.post(APPROVE, { request }, { cookie: signedIn })).status).toBe(400)
    }
    // 평소의 패스키 로그인에 한 서명도 안 된다.
    const plain = (await call.post(PASSKEY_OPTIONS)).body
    const reused = { request, state: plain.state, response: key.signIn(plain.options) }
    expect(await call.post(APPROVE, reused, { cookie: byPasskey })).toMatchObject({ status: 401, body: { reason: 'setup_expired' } })
    expect(await stored(db)).toEqual([])
  })

  it('does not travel between requests, nor into an ordinary sign-in', async () => {
    const { call, key } = await ready(await database())
    const [mine, theirs] = [await begin(call), await begin(call)]
    const { options, state } = (await call.post(OPTIONS, { request: mine.request })).body
    const proof = { state, response: key.signIn(options) }
    expect((await call.post(APPROVE, { request: theirs.request, ...proof })).body.reason).toBe('setup_expired')
    expect((await call.post(PASSKEY_SIGN_IN, proof)).body.reason).toBe('setup_expired')
    expect((await call.post(APPROVE, { request: mine.request, ...proof })).status).toBe(200)
    // 한 서명은 한 번이다.
    expect((await call.post(APPROVE, { request: mine.request, ...proof })).body.reason).toBe('passkey_invalid')
  })

  it('is refused when the signature was made elsewhere, and the failure is recorded', async () => {
    const { call, key, events } = await ready(await database())
    const { request } = await begin(call)
    const { options, state } = (await call.post(OPTIONS, { request })).body
    const response = key.signIn(options, { origin: 'https://stamp.example.com.evil.test' })
    expect(await call.post(APPROVE, { request, state, response })).toMatchObject({ status: 401, body: { reason: 'passkey_invalid' } })
    expect(events.at(-1)).toMatchObject({ action: 'auth.login_failed', outcome: 'failure', method: 'passkey', throughBrowser: true })
  })

  it('counts from the moment of the signature, not of the return', async () => {
    const clock = authenticatorClock()
    const { call, key } = await ready(await database())
    const app = await begin(call)
    const { code } = (await approve(call, app, key)).body
    clock.advance(4 * MINUTE)
    const cookie = jar((await finish(call, app, code)).cookies)
    clock.advance(5 * MINUTE)
    expect((await call.get('/api/auth/security', { cookie })).body.confirmed).toBe(true)
    clock.advance(2 * MINUTE)
    expect((await call.get('/api/auth/security', { cookie })).body.confirmed).toBe(false)
  })

  it('opens an account that needs two factors', async () => {
    const { auth, call, key } = await ready(await database())
    await auth.setSignInPolicy('password_and_second_factor')
    const app = await begin(call)
    const done = await finish(call, app, (await approve(call, app, key)).body.code)
    expect(done.body.status).toBe('signed_in')
    expect((await call.get(SESSION, { cookie: jar(done.cookies) })).status).toBe(200)
  })
})

describe('somebody else', () => {
  it('who sent me their link cannot use my approval without the number, and has five tries', async () => {
    const db = await database()
    const { call, key } = await ready(db)
    const before = await sessions(db)
    const attacker = await begin(call)
    const { code } = (await approve(call, attacker, key)).body // 속아서 눌렀다.
    for (let i = 0; i < 4; i++) expect(await finish(call, attacker, wrong(code))).toMatchObject(invalid)
    expect(await finish(call, attacker, wrong(code))).toMatchObject(exhausted)
    expect(await finish(call, attacker, code)).toMatchObject(exhausted)
    expect(await sessions(db)).toBe(before)
  })

  it('cannot make my app open their account', async () => {
    const started = await ready(await database())
    const { call } = started
    const attacker = await another(started, 'attacker')
    const [mine, theirs] = [await begin(call), await begin(call)]
    const { code } = (await approve(call, theirs, attacker.key)).body
    // 내 앱이 그 숫자를 받아도 내 요청에는 맞지 않고, 남의 요청에는 내 앱의 비밀값이 맞지 않는다.
    expect(await finish(call, mine, code)).toMatchObject(invalid)
    expect(await finish(call, { ...theirs, verifier: mine.verifier }, code)).toMatchObject(expired)
    expect((await finish(call, theirs, code)).body.user.username).toBe('attacker')
  })

  it('who found the request or the number, but not the secret of the app, gets nothing and costs no try', async () => {
    const { call, key } = await ready(await database())
    const app = await begin(call)
    const { code } = (await approve(call, app, key)).body
    const verifier = randomBytes(32).toString('base64url')
    for (let i = 0; i < 20; i++) expect(await finish(call, { ...app, verifier }, code)).toMatchObject(expired)
    expect((await finish(call, app, code)).status).toBe(200)
  })

  it('cannot forge or change a request', async () => {
    const { call, key } = await ready(await database())
    const app = await begin(call)
    const [body = '', signature = ''] = app.request.split('.')
    const longer = JSON.parse(Buffer.from(body, 'base64url').toString())
    longer.expires += MINUTE
    const ordinary = (await call.post(PASSKEY_OPTIONS)).body.state
    for (const request of [
      '',
      'x',
      body,
      `${body}.`,
      `${Buffer.from(JSON.stringify(longer)).toString('base64url')}.${signature}`,
      ordinary,
    ]) {
      expect(await call.post(OPTIONS, { request })).toMatchObject(expired)
      expect(await call.post(APPROVE, { request, state: ordinary, response: key.signIn({ challenge: 'x', rpId: 'x' }) })).toMatchObject(
        expired,
      )
      expect(await finish(call, { ...app, request }, '123456')).toMatchObject(expired)
    }
  })

  it.each([START, OPTIONS, APPROVE, FINISH])('cannot call %s from another site or over http', async (path) => {
    const { call } = await ready(await database())
    const other = await call.post(path, {}, { headers: { origin: 'https://evil.test', 'sec-fetch-site': 'cross-site' } })
    expect(other).toMatchObject({ status: 403, body: { reason: 'cross_origin' } })
    const plain = await call.post(path, {}, { headers: { origin: 'http://stamp.example.com' } })
    expect(plain).toMatchObject({ status: 403, body: { reason: 'https_required' } })
  })
})

describe('the limits', () => {
  it('work once, also when two arrive together', async () => {
    const db = await database()
    const { call, key } = await ready(db)
    const before = await sessions(db)
    const app = await begin(call)
    const { code } = (await approve(call, app, key)).body
    const replies = await atOnce(
      db,
      Array.from({ length: 4 }, () => () => finish(call, app, code)),
    )
    expect(replies.map((r) => r.status).sort()).toEqual([200, 401, 401, 401])
    expect(await sessions(db)).toBe(before + 1)
    expect(await finish(call, app, code)).toMatchObject(expired)
    // 끝난 요청은 다시 승인할 수도 없다.
    expect(await call.post(OPTIONS, { request: app.request })).toMatchObject(expired)
  })

  it('refuse to approve a request that ended while the passkey was being asked', async () => {
    const { call, key } = await ready(await database())
    const app = await begin(call)
    const late = (await call.post(OPTIONS, { request: app.request })).body
    const { code } = (await approve(call, app, key)).body
    expect((await finish(call, app, code)).status).toBe(200)
    const reply = await call.post(APPROVE, { request: app.request, state: late.state, response: key.signIn(late.options) })
    expect(reply).toMatchObject(expired)
  })

  it('count wrong numbers per request, over every approval and also when they arrive together', async () => {
    const db = await database()
    const { call, key } = await ready(db)
    const app = await begin(call)
    const first = (await approve(call, app, key)).body.code
    for (let i = 0; i < 3; i++) await finish(call, app, wrong(first))
    const { code } = (await approve(call, app, key)).body // 새 숫자를 받아도 처음으로 돌아가지 않는다.
    const replies = await atOnce(
      db,
      Array.from({ length: 4 }, () => () => finish(call, app, wrong(code))),
    )
    const over = 'app_code_exhausted'
    expect(replies.map((r) => r.body.reason).sort()).toEqual([over, over, over, 'app_code_invalid'])
    expect(await finish(call, app, code)).toMatchObject(exhausted)
    expect(await approve(call, app, key)).toMatchObject(exhausted)
  })

  it('do not count a number nobody could have made', async () => {
    const { call, key } = await ready(await database())
    const app = await begin(call)
    // 아직 승인하지 않았거나, 여섯 자리가 아니다.
    for (let i = 0; i < 6; i++) expect(await finish(call, app, '123456')).toMatchObject(invalid)
    const { code } = (await approve(call, app, key)).body
    for (const text of ['', '12345', '1234567', 'abcdef', '１２３４５６']) expect(await finish(call, app, text)).toMatchObject(invalid)
    for (let i = 0; i < 4; i++) await finish(call, app, wrong(code))
    expect((await finish(call, app, code)).status).toBe(200)
  })

  it('end everything five minutes after the app asked', async () => {
    const clock = authenticatorClock()
    const db = await database()
    const { call, key } = await ready(db)
    const [approved, waiting] = [await begin(call), await begin(call)]
    clock.advance(3 * MINUTE)
    const reply = await approve(call, approved, key)
    expect(reply.body.expiresIn).toBe(120) // 늦게 승인해도 처음부터의 5분이다.
    // 저장한 줄도 그때까지만 남는다.
    const { rows } = await db.owner.pool.query('SELECT extract(epoch FROM expires_at - now())::float AS left FROM core.verification')
    expect(rows[0].left).toBeGreaterThan(60)
    expect(rows[0].left).toBeLessThanOrEqual(120)
    const asked = (await call.post(OPTIONS, { request: waiting.request })).body
    clock.advance(2 * MINUTE + 1)
    expect(await finish(call, approved, reply.body.code)).toMatchObject(expired)
    expect(await call.post(OPTIONS, { request: waiting.request })).toMatchObject(expired)
    const late = { request: waiting.request, state: asked.state, response: key.signIn(asked.options) }
    expect(await call.post(APPROVE, late)).toMatchObject(expired)
  })

  it('leave no old rows behind', async () => {
    const db = await database()
    const { call, key } = await ready(db)
    await approve(call, await begin(call), key)
    await db.owner.pool.query(`UPDATE core.verification SET expires_at = now() - interval '1 second'`)
    await db.owner.pool.query(
      `INSERT INTO core.verification (id, identifier, value, expires_at) VALUES (gen_random_uuid(), 'of-somebody-else', '{}', now() - interval '1 hour')`,
    )
    await approve(call, await begin(call), key)
    expect((await stored(db)).map((row) => row.identifier).sort()).toEqual(['app-sign-in', 'of-somebody-else'])
  })
})

describe('the wrong account', () => {
  it('can be replaced, and its number stops working at once', async () => {
    const started = await ready(await database())
    const { call, key } = started
    const second = await another(started)
    const app = await begin(call)
    const first = (await approve(call, app, key)).body
    // 「다른 계정 사용」을 누른 순간이다. 아직 새로 확인하지 않았다.
    const asked = (await call.post(OPTIONS, { request: app.request })).body
    expect(await finish(call, app, first.code)).toMatchObject(invalid)
    const proof = { request: app.request, state: asked.state, response: second.key.signIn(asked.options) }
    const next = (await call.post(APPROVE, proof)).body
    expect(next.user.username).toBe('second')
    if (next.code !== first.code) expect(await finish(call, app, first.code)).toMatchObject(invalid)
    expect((await finish(call, app, next.code)).body.user.username).toBe('second')
  })
})

describe('an account that changed in between', () => {
  const blocked = { status: 403, cookies: [], body: { reason: 'account_blocked', userMessage: '비활성화된 계정입니다.' } }

  it('is not let in when the service blocked it, before or after the approval', async () => {
    const names = new Set<string>()
    const blockSignIn = vi.fn<NonNullable<AuthOptions['blockSignIn']>>(async ({ username }) =>
      names.has(username) ? { userMessage: '비활성화된 계정입니다.' } : null,
    )
    const db = await database()
    const { call, key, events } = await ready(db, { blockSignIn })
    const before = await sessions(db)
    const app = await begin(call)
    const { code } = (await approve(call, app, key)).body
    names.add('owner.one')
    expect(await finish(call, app, code)).toMatchObject(blocked)
    expect(await approve(call, await begin(call), key)).toMatchObject(blocked)
    expect(events.at(-1)).toMatchObject({ action: 'auth.login_failed', outcome: 'denied', throughBrowser: true })
    expect(await sessions(db)).toBe(before)
  })

  it('is not opened by a passkey that was removed', async () => {
    const { call, key, cookie } = await ready(await database())
    const app = await begin(call)
    const { code } = (await approve(call, app, key)).body
    const { id } = (await call.get('/api/auth/security', { cookie })).body.passkeys[0]
    expect((await call.post('/api/auth/passkeys/remove', { id }, { cookie })).status).toBe(204)
    expect(await finish(call, app, code)).toMatchObject(expired)
  })

  it('is not opened by an approval from before the password changed', async () => {
    const { call, key, cookie } = await ready(await database())
    const app = await begin(call)
    const { code } = (await approve(call, app, key)).body
    const change = { currentPassword: PASSWORD, newPassword: 'another correct battery staple' }
    expect((await call.post('/api/auth/change-password', change, { cookie })).status).toBe(204)
    expect(await finish(call, app, code)).toMatchObject(expired)
  })
})

it('keeps the secret of the app, the request and the number out of the database and the events', async () => {
  const db = await database()
  const { call, key, events } = await ready(db)
  const queries = recordQueries()
  const app = await begin(call)
  const { code } = (await approve(call, app, key)).body
  await finish(call, app, wrong(code))
  await finish(call, app, code)
  const rows = [await stored(db), events]
  const written = [...queries(), JSON.stringify(rows)].join('\n')
  expect(written).toContain('app-sign-in')
  for (const secret of [app.verifier, app.request, app.tag]) expect(written).not.toContain(secret)
  // 앱에 넣을 숫자는 늘 글자다. 여섯 자리인 기한(밀리초)이나 해시 속 숫자와 우연히 같을 수 있어, 수를 빼고 따로 선 것만 찾는다.
  const sent = [queries().map((query) => JSON.parse(query)), rows]
  const strings = JSON.stringify(sent, (_, value) => (typeof value === 'number' ? null : value))
  expect(strings).not.toMatch(new RegExp(`(?<=\\\\n|[^0-9A-Za-z])${code}(?![0-9A-Za-z])`))
  // 여섯 자리는 백만 번이면 모두 해 볼 수 있다. DB를 읽은 사람이 견줄 수 있는 해시를 남기지 않는다.
  const guesses = [code, `${app.request}${code}`, `${code}${app.request}`]
  for (const text of guesses) {
    const hash = createHash('sha256').update(text).digest()
    for (const encoding of ['hex', 'base64', 'base64url'] as const) expect(written).not.toContain(hash.toString(encoding))
  }
})
