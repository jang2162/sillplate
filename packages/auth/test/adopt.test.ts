import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto'
import { createDb, grantAppLogin, runMigrations } from '@sillplate/db'
import { createTestAppLogin, createTestDatabase, startPostgres } from '@sillplate/testing'
import { hashPassword, verifyPassword } from 'better-auth/crypto'
import type pg from 'pg'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { adoptAccounts, adoptInstance } from '../src/adopt.ts'
import type { PreviousLogin } from '../src/auth.ts'
import type { PasswordFormat } from '../src/engine.ts'
import { readCookie } from '../src/request.ts'
import { authGrants } from '../src/source.ts'
import { completedAuth, jar, rolesDatabase, SETUP, SOURCES, startAuth } from './helpers.ts'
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

type Cost = { N: number; r: number; p: number }
const derive = (password: string, salt: Buffer, length: number, { N, r, p }: Cost) =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(password, salt, length, { N, r, p, maxmem: 256 * N * r }, (e, k) => (e ? reject(e) : resolve(k))),
  )

/** `scrypt$N$r$p$salt$hash`. 비용이 다른 두 앱이 쓴다. */
const dollar = (cost: Cost): PasswordFormat => ({
  async hash(password) {
    const salt = randomBytes(16)
    const key = await derive(password.normalize('NFC'), salt, 32, cost)
    return ['scrypt', cost.N, cost.r, cost.p, salt.toString('base64url'), key.toString('base64url')].join('$')
  },
  async verify(hash, password) {
    const [, N, r, p, salt, key] = hash.split('$')
    const expected = Buffer.from(key!, 'base64url')
    return timingSafeEqual(
      await derive(password.normalize('NFC'), Buffer.from(salt!, 'base64url'), 32, { N: Number(N), r: Number(r), p: Number(p) }),
      expected,
    )
  },
})

/** `scrypt:salt:hash`. Node의 기본 비용이다. */
const colon: PasswordFormat = {
  async hash(password) {
    const salt = randomBytes(16)
    return `scrypt:${salt.toString('base64url')}:${(await derive(password, salt, 64, { N: 16384, r: 8, p: 1 })).toString('base64url')}`
  },
  async verify(hash, password) {
    const [, salt, key] = hash.split(':')
    return timingSafeEqual(
      await derive(password, Buffer.from(salt!, 'base64url'), 64, { N: 16384, r: 8, p: 1 }),
      Buffer.from(key!, 'base64url'),
    )
  },
}

const betterAuth: PasswordFormat = { hash: hashPassword, verify: (hash, password) => verifyPassword({ hash, password }) }

const formats: [string, PasswordFormat, RegExp][] = [
  ['scrypt$32768$8$1', dollar({ N: 32768, r: 8, p: 1 }), /^scrypt\$32768\$8\$1\$/],
  ['scrypt$16384$8$1', dollar({ N: 16384, r: 8, p: 1 }), /^scrypt\$16384\$8\$1\$/],
  ['scrypt:', colon, /^scrypt:/],
  ['Better Auth', betterAuth, /^[0-9a-f]{32}:[0-9a-f]{128}$/],
]

const OLD_PASSWORD = 'short-old' // 옛 앱은 더 짧은 것도 받았다.
const NEW_PASSWORD = 'a much longer new passphrase'
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

/**
 * 앞 버전의 앱. 자기 표만 알고 core의 로그인은 모른다. 되돌린 뒤에 도는 것이 이것이다.
 * `connect`는 새 버전이 첫째 릴리스에서 주는 `previous`다.
 */
function oldApp(format: PasswordFormat) {
  const COOKIE = 'old_session'
  const userOf = async (q: pg.Pool | pg.ClientBase, token: string | undefined) =>
    token === undefined
      ? null
      : ((await (q as pg.Pool).query('SELECT user_id FROM public.sessions WHERE token_hash = $1 AND expires_at > now()', [sha256(token)]))
          .rows[0]?.user_id ?? null)
  const app = {
    async signIn(pool: pg.Pool, email: string, password: string): Promise<string | null> {
      const { rows } = await pool.query('SELECT id, password_hash FROM public.users WHERE email = $1', [email])
      if (!rows[0] || !(await format.verify(rows[0].password_hash, password))) return null
      const token = randomBytes(32).toString('base64url')
      await pool.query("INSERT INTO public.sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '30 days')", [
        sha256(token),
        rows[0].id,
      ])
      return token
    },
    session: (pool: pg.Pool, token: string) => userOf(pool, token),
    async changePassword(pool: pg.Pool, email: string, password: string) {
      await pool.query('UPDATE public.users SET password_hash = $2 WHERE email = $1', [email, await format.hash(password)])
    },
    /** 새 버전의 `migrate`. 첫째 릴리스 동안 실행할 때마다 부른다. */
    async migrate(pool: pg.Pool) {
      const { rows } = await pool.query('SELECT id, email, name, admin, password_hash FROM public.users ORDER BY created_at')
      await adoptAccounts(pool, {
        organizationName: '이미 쓰던 팀',
        accounts: rows.map((u) => ({
          id: u.id,
          email: u.email,
          name: u.name,
          role: u.admin ? 'admin' : 'user',
          passwordHash: u.password_hash,
        })),
      })
    },
    connect: (pool: pg.Pool): PreviousLogin => ({
      password: format === betterAuth ? undefined : format,
      savePassword: async (client, { userId, hash }) => {
        await client.query('UPDATE public.users SET password_hash = $2 WHERE id = $1', [userId, hash])
      },
      sessions: {
        find: (request) => userOf(pool, readCookie(request, COOKIE)),
        revoke: async (request) => {
          const token = readCookie(request, COOKIE)
          if (token === undefined) return []
          await pool.query('DELETE FROM public.sessions WHERE token_hash = $1', [sha256(token)])
          return [`${COOKIE}=; Max-Age=0; Path=/`]
        },
        revokeAll: async (client, userId) => {
          await client.query('DELETE FROM public.sessions WHERE user_id = $1', [userId])
        },
      },
    }),
    cookie: (token: string) => `${COOKIE}=${token}`,
  }
  return app
}

const USERS = [
  { id: randomUUID(), email: 'owner@example.com', name: '주인', admin: true },
  { id: randomUUID(), email: 'owner@other.example', name: '동료', admin: false },
]

/** core의 로그인이 없던 서버를 만들고 새 버전의 `migrate`까지 돌린다. */
async function upgraded(format: PasswordFormat, users = USERS): Promise<TestDb> {
  const url = await createTestDatabase(server.url)
  const owner = createDb({ DATABASE_URL: url, DATABASE_POOL_MAX: 3 }, { onError: () => undefined })
  await runMigrations({ pool: owner.pool, sources: SOURCES.slice(0, 1) })
  await owner.pool.query(
    `CREATE TABLE public.users (id uuid PRIMARY KEY, email text NOT NULL UNIQUE, name text NOT NULL, admin boolean NOT NULL, password_hash text NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp());
     CREATE TABLE public.sessions (token_hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES public.users (id), expires_at timestamptz NOT NULL)`,
  )
  for (const u of users) {
    await owner.pool.query('INSERT INTO public.users (id, email, name, admin, password_hash) VALUES ($1, $2, $3, $4, $5)', [
      u.id,
      u.email,
      u.name,
      u.admin,
      await format.hash(OLD_PASSWORD),
    ])
  }
  await runMigrations({ pool: owner.pool, sources: SOURCES })
  const login = await createTestAppLogin(url)
  const own = {
    tables: ['public.users', 'public.sessions'],
    privileges: ['SELECT' as const, 'INSERT' as const, 'UPDATE' as const, 'DELETE' as const],
  }
  await grantAppLogin({ pool: owner.pool, login: login.role, grants: [...authGrants, own] })
  const app = createDb({ DATABASE_URL: login.url, DATABASE_POOL_MAX: 8 }, { onError: () => undefined })
  const db = { ...app, url: login.url, owner, close: () => Promise.all([app.close(), owner.close()]).then(() => undefined) }
  open.push(db)
  return db
}

const SIGN_IN = '/api/auth/sign-in'
const SESSION = '/api/auth/session'
const CHANGE = '/api/auth/change-password'

describe.each(formats)('accounts with %s passwords', (_name, format, shape) => {
  it('sign in unchanged, by email or by the username made for them', async () => {
    const old = oldApp(format)
    const db = await upgraded(format)
    await old.migrate(db.owner.pool)
    const { call, log, auth } = await startAuth(db, { previous: old.connect(db.pool) })
    expect(log).toEqual([])
    expect((await auth.publicConfig()).auth.setup).toEqual({ required: false })
    expect((await auth.listAccounts()).map((a) => [a.username, a.role])).toEqual([
      ['owner', 'admin'],
      ['owner-2', 'user'],
    ])
    for (const login of ['owner@example.com', 'owner', 'OWNER@other.example', 'owner-2']) {
      expect((await call.post(SIGN_IN, { login, password: OLD_PASSWORD })).status, login).toBe(200)
      expect((await call.post(SIGN_IN, { login, password: 'not the one' })).status, login).toBe(401)
    }
  })

  it('keep working in the previous version after the password changed in the new one', async () => {
    const old = oldApp(format)
    const db = await upgraded(format)
    await old.migrate(db.owner.pool)
    const { call, auth } = await startAuth(db, { previous: old.connect(db.pool) })
    const cookie = jar((await call.post(SIGN_IN, { login: 'owner', password: OLD_PASSWORD })).cookies)
    expect((await call.post(CHANGE, { currentPassword: OLD_PASSWORD, newPassword: NEW_PASSWORD }, { cookie })).status).toBe(204)
    const { key } = await auth.createRecoveryLink('owner-2')
    expect((await call.post('/api/auth/recover', { key, password: `${NEW_PASSWORD} 2` })).status).toBe(204)

    // 앞 버전으로 되돌린다.
    expect(await old.signIn(db.pool, 'owner@example.com', NEW_PASSWORD)).not.toBeNull()
    expect(await old.signIn(db.pool, 'owner@other.example', `${NEW_PASSWORD} 2`)).not.toBeNull()
    expect(await old.signIn(db.pool, 'owner@example.com', OLD_PASSWORD)).toBeNull()
    const { rows } = await db.owner.pool.query('SELECT password_hash FROM public.users')
    for (const row of rows) expect(row.password_hash).toMatch(shape)
  })
})

describe('the first release', () => {
  const old = oldApp(colon)
  const start = async () => {
    const db = await upgraded(colon)
    await old.migrate(db.owner.pool)
    return { db, ...(await startAuth(db, { previous: old.connect(db.pool) })) }
  }

  it('turns an old cookie into a new session, and the old one still works after a rollback', async () => {
    const { db, call } = await start()
    const token = (await old.signIn(db.pool, 'owner@example.com', OLD_PASSWORD))!
    const first = await call.get(SESSION, { cookie: old.cookie(token) })
    expect(first).toMatchObject({ status: 200, body: { user: { username: 'owner', email: 'owner@example.com' } } })
    const fresh = jar(first.cookies)
    expect(fresh).toContain('session_token=')
    // 로그아웃한 뒤에도 남의 실패에 막히지 않게 기억 쿠키도 준다.
    expect(fresh).toContain('known_browser=')
    expect((await call.get(SESSION, { cookie: fresh })).status).toBe(200)
    expect(await old.session(db.pool, token)).toBe(USERS[0]!.id)
    expect((await call.get(SESSION, { cookie: old.cookie('made-up') })).status).toBe(401)
  })

  it('makes one session for a page that sends many requests with the old cookie', async () => {
    const { db, call } = await start()
    const token = (await old.signIn(db.pool, 'owner@example.com', OLD_PASSWORD))!
    const all = await Promise.all(Array.from({ length: 8 }, () => call.get(SESSION, { cookie: old.cookie(token) })))
    expect(all.map((r) => r.status)).toEqual(Array(8).fill(200))
    expect((await db.pool.query('SELECT FROM core.session')).rowCount).toBe(1)
  })

  it('signs out of both', async () => {
    const { db, call } = await start()
    const token = (await old.signIn(db.pool, 'owner@example.com', OLD_PASSWORD))!
    const cookie = `${old.cookie(token)}; ${jar((await call.get(SESSION, { cookie: old.cookie(token) })).cookies)}`
    const out = await call.post('/api/auth/sign-out', undefined, { cookie })
    expect(out.cookies.join()).toContain('old_session=; Max-Age=0')
    expect((await call.get(SESSION, { cookie })).status).toBe(401)
    expect(await old.session(db.pool, token)).toBeNull()
  })

  it('ends the old sessions of a person whose password changed, in the same transaction', async () => {
    const { db, call } = await start()
    const stolen = (await old.signIn(db.pool, 'owner@example.com', OLD_PASSWORD))!
    const colleague = (await old.signIn(db.pool, 'owner@other.example', OLD_PASSWORD))!
    const cookie = jar((await call.post(SIGN_IN, { login: 'owner', password: OLD_PASSWORD })).cookies)
    const change = { currentPassword: OLD_PASSWORD, newPassword: NEW_PASSWORD }

    // 옛 표에 쓰지 못하면 새 표도 바뀌지 않는다. 갈라지면 되돌렸을 때 들어올 수 없다.
    const previous = { ...old.connect(db.pool), savePassword: async () => Promise.reject(new Error('old table is gone')) }
    const broken = await startAuth(db, { previous })
    await expect(broken.call.post(CHANGE, change, { cookie })).rejects.toThrow('old table is gone')
    expect((await call.post(SIGN_IN, { login: 'owner', password: OLD_PASSWORD })).status).toBe(200)

    expect((await call.post(CHANGE, change, { cookie })).status).toBe(204)
    expect(await old.session(db.pool, stolen)).toBeNull()
    expect((await call.get(SESSION, { cookie: old.cookie(stolen) })).status).toBe(401)
    expect(await old.session(db.pool, colleague)).toBe(USERS[1]!.id)
  })

  it('takes over what changed while the previous version was back', async () => {
    const { db, call, auth } = await start()
    await auth.createAdmin({ username: 'new-admin', password: NEW_PASSWORD })
    const cookie = jar((await call.post(SIGN_IN, { login: 'owner', password: OLD_PASSWORD })).cookies)
    const colleague = jar((await call.post(SIGN_IN, { login: 'owner-2', password: OLD_PASSWORD })).cookies)
    // 되돌린 앞 버전에서 비밀번호를 바꾸고, 새 버전을 다시 올린다.
    await old.changePassword(db.pool, 'owner@example.com', NEW_PASSWORD)
    await old.migrate(db.owner.pool)
    expect((await call.post(SIGN_IN, { login: 'owner', password: OLD_PASSWORD })).status).toBe(401)
    expect((await call.post(SIGN_IN, { login: 'owner', password: NEW_PASSWORD })).status).toBe(200)
    expect((await call.get(SESSION, { cookie })).status).toBe(401)
    expect((await call.get(SESSION, { cookie: colleague })).status).toBe(200)
    expect((await auth.listAccounts()).map((a) => a.username)).toEqual(['new-admin', 'owner', 'owner-2'])
  })
})

describe('adoptAccounts', () => {
  it('keeps carried-over emails apart from verified ones, and joins the default organization', async () => {
    const db = await upgraded(colon)
    await oldApp(colon).migrate(db.owner.pool)
    const { rows } = await db.pool.query(
      `SELECT u.id, u.name, u.email, u.email_verified, u.email_sign_in, o.slug, o.name AS org, m.role FROM core."user" u
       JOIN core.member m ON m.user_id = u.id JOIN core.organization o ON o.id = m.org_id ORDER BY u.username`,
    )
    expect(rows).toEqual([
      {
        id: USERS[0]!.id,
        name: '주인',
        email: 'owner@example.com',
        email_verified: false,
        email_sign_in: true,
        slug: 'default',
        org: '이미 쓰던 팀',
        role: 'owner',
      },
      {
        id: USERS[1]!.id,
        name: '동료',
        email: 'owner@other.example',
        email_verified: false,
        email_sign_in: true,
        slug: 'default',
        org: '이미 쓰던 팀',
        role: 'member',
      },
    ])
  })

  it('keeps organizations the service already had, and accounts without an email', async () => {
    const db = await upgraded(colon, [])
    const [org, id] = [randomUUID(), randomUUID()]
    await adoptAccounts(db.owner.pool, {
      organizations: [{ id: org, slug: 'acme', name: 'Acme' }],
      accounts: [
        { id, username: 'Solo', role: 'admin', passwordHash: await colon.hash(OLD_PASSWORD), organizations: [{ id: org, role: 'owner' }] },
      ],
    })
    const { rows } = await db.pool.query(
      `SELECT u.username, u.email, u.email_sign_in, m.org_id, m.role FROM core."user" u JOIN core.member m ON m.user_id = u.id`,
    )
    expect(rows).toEqual([{ username: 'solo', email: `${id}@noemail.invalid`, email_sign_in: false, org_id: org, role: 'owner' }])
    expect((await db.pool.query('SELECT slug FROM core.organization')).rows).toEqual([{ slug: 'acme' }])
  })

  describe('when two accounts want one email', () => {
    const [FIRST, SECOND, THIRD] = [randomUUID(), randomUUID(), randomUUID()]
    const account = async (id: string, email: string, password: string) => ({ id, email, passwordHash: await colon.hash(password) })
    const adopt = async (db: TestDb, accounts: Awaited<ReturnType<typeof account>>[]) => {
      const warnings: string[] = []
      await adoptAccounts(db.owner.pool, { accounts, onWarning: (m) => warnings.push(m) })
      return warnings
    }
    const emails = async (db: TestDb) =>
      (await db.pool.query(`SELECT username, email, email_sign_in AS sign_in FROM core."user" ORDER BY username`)).rows.map((r) => [
        r.username,
        r.email.replace(/^[0-9a-f-]{36}@/, '<id>@'),
        r.sign_in,
      ])

    it('the first keeps it, the other signs in by username, and the warning says who', async () => {
      const db = await upgraded(colon, [])
      const accounts = [
        await account(FIRST, 'Kim@example.com', 'password of first'),
        await account(SECOND, 'kim@Example.com ', 'password of second'),
      ]
      // 실행할 때마다 같은 답이어야 한다. 순서가 바뀌어도 이미 쓰던 사람의 이메일을 빼앗지 않는다.
      for (const list of [accounts, accounts, accounts.toReversed()]) {
        expect(await adopt(db, list)).toEqual([
          expect.stringMatching(new RegExp(`^kim-2 계정\\(${SECOND}\\)의 이메일은 kim 계정과 겹칩니다\\.`)),
        ])
        expect(await emails(db)).toEqual([
          ['kim', 'kim@example.com', true],
          ['kim-2', '<id>@noemail.invalid', false],
        ])
      }
      const { call } = await startAuth(db, { previous: { password: colon } })
      const status = async (login: string, password: string) => (await call.post(SIGN_IN, { login, password })).status
      expect(await status('KIM@example.com', 'password of first')).toBe(200)
      expect(await status('kim@example.com', 'password of second')).toBe(401)
      expect(await status('kim-2', 'password of second')).toBe(200)
    })

    it('an account that only core knows keeps its email', async () => {
      const db = await upgraded(colon, [])
      await db.pool.query(
        `INSERT INTO core."user" (id, username, name, email, email_verified) VALUES ($1, 'verified', 'v', 'kim@example.com', true)`,
        [THIRD],
      )
      expect(await adopt(db, [await account(FIRST, 'kim@example.com', 'password of first')])).toEqual([
        expect.stringContaining('verified 계정과 겹칩니다'),
      ])
      expect(await emails(db)).toEqual([
        ['kim', '<id>@noemail.invalid', false],
        ['verified', 'kim@example.com', false],
      ])
    })

    it('two people who swapped emails while the previous version was back get them swapped', async () => {
      const db = await upgraded(colon, [])
      const list = (a: string, b: string) => Promise.all([account(FIRST, a, 'password of first'), account(SECOND, b, 'password of second')])
      expect(await adopt(db, await list('kim@example.com', 'lee@example.com'))).toEqual([])
      expect(await adopt(db, await list('lee@example.com', 'kim@example.com'))).toEqual([])
      expect(await emails(db)).toEqual([
        ['kim', 'lee@example.com', true],
        ['lee', 'kim@example.com', true],
      ])
    })
  })

  it('does nothing on a server without accounts, so a new server still asks for the setup', async () => {
    const db = await rolesDatabase(server.url)
    open.push(db)
    await adoptAccounts(db.owner.pool, { accounts: [] })
    const { log, auth } = await startAuth(db)
    expect(log[0]).toBe('mintage-stamp의 초기 설정이 필요합니다.')
    await expect(auth.gate({ method: 'GET', path: '/api/v1/notes', headers: {} })).rejects.toMatchObject({ status: 401 })
  })

  it('fails loudly when it was not told how to read the old passwords', async () => {
    const db = await upgraded(colon)
    await oldApp(colon).migrate(db.owner.pool)
    const { call } = await startAuth(db, { previous: undefined })
    await expect(call.post(SIGN_IN, { login: 'owner', password: OLD_PASSWORD })).rejects.toThrow('previous.password')
  })
})

describe('a server that only had an admin token', () => {
  const TOKEN = 'old-admin-token'
  const setup = { verifyPreviousToken: async (token: string) => token === TOKEN }
  const FINISH = '/api/auth/setup'

  it('keeps its API open to tokens before anyone makes an account', async () => {
    const { auth, log } = await startAuth(await upgraded(colon, []), { setup })
    await expect(
      auth.gate({ method: 'POST', path: '/api/v1/upload', headers: { authorization: `Bearer ${TOKEN}` } }),
    ).resolves.toBeUndefined()
    expect(log[0]).toBe('mintage-stamp의 로그인 계정을 만들어야 합니다.')
    expect((await auth.publicConfig()).auth.setup).toMatchObject({ required: true, previousToken: true })
  })

  it('makes the first account with the old token or with the key', async () => {
    const byToken = await startAuth(await upgraded(colon, []), { setup })
    expect((await byToken.call.post(`${FINISH}/check`, { previousToken: TOKEN })).body).toEqual({ expiresAt: null })
    expect((await byToken.call.post(FINISH, { previousToken: TOKEN, ...SETUP })).status).toBe(200)
    expect((await byToken.call.post(FINISH, { previousToken: TOKEN, ...SETUP, username: 'second' })).status).toBe(409)
    await completedAuth(await upgraded(colon, []), { setup })
  })

  it('counts wrong tokens with wrong keys, and stops comparing tokens at the limit', async () => {
    const { call, key } = await startAuth(await upgraded(colon, []), { setup })
    for (let i = 0; i < 5; i++)
      expect((await call.post(FINISH, { previousToken: `guess${i}`, ...SETUP })).body.reason).toBe('setup_key_invalid')
    for (let i = 0; i < 5; i++) expect((await call.post(FINISH, { key: '00000-00000-00000-00000', ...SETUP })).status).toBe(401)
    // 사람이 정한 값일 수 있어 맞는 토큰도 기다려야 한다. 키는 그대로 통한다.
    expect((await call.post(FINISH, { previousToken: TOKEN, ...SETUP })).status).toBe(429)
    expect((await call.post(FINISH, { key: key(), ...SETUP })).status).toBe(200)
  })

  it('reserves the attempt before comparing, so guesses sent at once do not slip through', async () => {
    let compared = 0
    const slow = { verifyPreviousToken: async () => (compared++, new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 20))) }
    const { call } = await startAuth(await upgraded(colon, []), { setup: slow })
    const all = await Promise.all(Array.from({ length: 40 }, (_, i) => call.post(FINISH, { previousToken: `guess${i}`, ...SETUP })))
    expect(compared).toBe(10)
    expect(all.filter((r) => r.status === 429)).toHaveLength(30)
  })

  it('does not count an attempt it could not compare', async () => {
    let down = true
    const flaky = {
      verifyPreviousToken: async (token: string) => {
        if (down) throw new Error('database is restarting')
        return token === TOKEN
      },
    }
    const { call } = await startAuth(await upgraded(colon, []), { setup: flaky })
    for (let i = 0; i < 12; i++)
      await expect(call.post(FINISH, { previousToken: TOKEN, ...SETUP })).rejects.toThrow('database is restarting')
    down = false
    expect((await call.post(FINISH, { previousToken: TOKEN, ...SETUP })).status).toBe(200)
  })

  /** core의 마이그레이션이 도는 때 `public`이 비어 있어 새 서버로 보인다. 옛 데이터는 그 뒤에 들어온다. */
  it('moved in from another database counts as one once the service says so', async () => {
    const db = await rolesDatabase(server.url)
    open.push(db)
    const before = await startAuth(db, { setup })
    await expect(before.auth.gate({ method: 'GET', path: '/api/v1/notes', headers: {} })).rejects.toMatchObject({ status: 401 })

    await adoptInstance(db.owner.pool)
    await adoptInstance(db.owner.pool)

    const { auth, call } = await startAuth(db, { setup })
    await auth.gate({ method: 'GET', path: '/api/v1/notes', headers: {} })
    expect((await auth.publicConfig()).auth.setup).toMatchObject({ required: true, previousToken: true })
    expect((await call.post(FINISH, { previousToken: TOKEN, ...SETUP })).status).toBe(200)
  })

  it('does not reopen a finished setup when it is marked late', async () => {
    const db = await rolesDatabase(server.url)
    open.push(db)
    await completedAuth(db)
    await adoptInstance(db.owner.pool)
    const { auth, log } = await startAuth(db, { setup })
    expect(log).toEqual([])
    expect((await auth.publicConfig()).auth.setup).toEqual({ required: false })
    const { rows } = await db.owner.pool.query('SELECT adopted_at FROM core.instance')
    expect(rows).toEqual([{ adopted_at: null }])
  })

  it('is not asked for a token on a new server', async () => {
    const db = await rolesDatabase(server.url)
    open.push(db)
    const { auth, call } = await startAuth(db, { setup })
    expect((await auth.publicConfig()).auth.setup).toMatchObject({ previousToken: false })
    expect((await call.post(FINISH, { previousToken: TOKEN, ...SETUP })).status).toBe(401)
  })
})
