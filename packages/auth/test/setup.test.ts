import { startPostgres } from '@sillplate/testing'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { hashKey } from '../src/key.ts'
import { completedAuth, jar, PASSWORD, PUBLIC_URL, recordQueries, rolesDatabase, SETUP, singleDatabase, startAuth } from './helpers.ts'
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

async function database(create = rolesDatabase): Promise<TestDb> {
  const db = await create(server.url)
  open.push(db)
  return db
}
const count = async (db: TestDb, table: string) => Number((await db.pool.query(`SELECT count(*) AS n FROM core."${table}"`)).rows[0].n)
const CHECK = '/api/auth/setup/check'
const FINISH = '/api/auth/setup'

describe.each([
  ['roles', rolesDatabase],
  ['single', singleDatabase],
] as const)('first setup in %s mode', (_name, create) => {
  it('creates the default organization and its owner, and signs them in', async () => {
    const db = await database(create)
    const { call, key, log } = await startAuth(db, { previous: undefined })
    expect(log.join('\n')).toBe(`mintage-stamp의 초기 설정이 필요합니다.
24시간 안에 아래 링크를 여세요. 한 번만 사용할 수 있습니다.

  ${PUBLIC_URL}/setup#${key()}

다른 주소로 접속하면 그 주소의 /setup에서 키를 입력하세요: ${key()}
새 키 발급: mintage-server setup key`)

    const checked = await call.post(CHECK, { key: key().toLowerCase().replaceAll('-', ' ') })
    expect(checked.status).toBe(200)
    expect(Date.parse(checked.body.expiresAt) - Date.now()).toBeGreaterThan(23 * 3_600_000)
    expect(Date.parse(checked.body.expiresAt) - Date.now()).toBeLessThanOrEqual(24 * 3_600_000 + 5_000)

    const done = await call.post(FINISH, { key: key(), ...SETUP })
    expect(done).toMatchObject({
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
      body: { status: 'signed_in', user: { username: 'owner.one', name: 'owner.one', email: null, role: 'admin' } },
    })
    const session = await call.get('/api/auth/session', { cookie: jar(done.cookies) })
    expect(session).toMatchObject({ status: 200, body: { user: done.body.user } })
    expect((await db.pool.query('SELECT password FROM core.account')).rows[0].password).toMatch(/^[0-9a-f]{32}:[0-9a-f]{128}$/)
    expect((await call.post('/api/auth/sign-in', { login: 'owner.one', password: PASSWORD })).status).toBe(200)
    expect((await call.post('/api/auth/sign-in', { login: 'owner.one', password: `${PASSWORD}!` })).status).toBe(401)

    const { rows } = await db.pool.query(
      `SELECT o.id, o.slug, o.name, o.kind, m.role, u.username FROM core.organization o JOIN core.member m ON m.org_id = o.id JOIN core."user" u ON u.id = m.user_id`,
    )
    expect(rows).toEqual([
      { id: '00000000-0000-7000-8000-000000000001', slug: 'default', name: '우리 팀', kind: 'team', role: 'owner', username: 'owner.one' },
    ])
  })
})

describe('the setup key', () => {
  it('works once', async () => {
    const db = await database()
    const { call, key } = await completedAuth(db)
    for (const path of [CHECK, FINISH]) {
      expect(await call.post(path, { key: key(), ...SETUP, username: 'second' })).toMatchObject({
        status: 409,
        body: { code: 'conflict', reason: 'setup_completed' },
      })
    }
    expect(await count(db, 'user')).toBe(1)
  })

  it('stops working after 24 hours and says so only to its owner', async () => {
    const db = await database()
    const { call, key } = await startAuth(db)
    await db.pool.query("UPDATE core.instance SET setup_key_expires_at = now() - interval '1 second'")
    for (const path of [CHECK, FINISH]) {
      expect(await call.post(path, { key: key(), ...SETUP })).toMatchObject({ status: 401, body: { reason: 'setup_key_expired' } })
      expect(await call.post(path, { key: '00000-00000-00000-00000', ...SETUP })).toMatchObject({
        status: 401,
        body: { reason: 'setup_key_invalid' },
      })
    }
    expect(await count(db, 'user')).toBe(0)
  })

  it('is replaced when the server starts again or the command runs', async () => {
    const db = await database()
    const first = await startAuth(db)
    const second = await startAuth(db)
    const lines: string[] = []
    await second.auth.createSetupKey((line) => lines.push(line))
    const third = /#([0-9A-Z-]{23})$/m.exec(lines.join('\n'))![1]!
    expect(new Set([first.key(), second.key(), third]).size).toBe(3)
    for (const old of [first.key(), second.key()]) {
      expect(await first.call.post(FINISH, { key: old, ...SETUP })).toMatchObject({ status: 401, body: { reason: 'setup_key_invalid' } })
    }
    // 키를 낸 서버와 받는 서버가 달라도 된다.
    expect((await first.call.post(FINISH, { key: third, ...SETUP })).status).toBe(200)
  })

  it('lets one of two people finish when both press at once', async () => {
    const db = await database()
    const { call, key } = await startAuth(db)
    const results = await Promise.all(['alice', 'bobby', 'carol'].map((username) => call.post(FINISH, { key: key(), ...SETUP, username })))
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409])
    expect([await count(db, 'user'), await count(db, 'organization'), await count(db, 'member')]).toEqual([1, 1, 1])
  })

  it('is checked again inside the transaction, so a key replaced meanwhile does not finish', async () => {
    const db = await database()
    let replace = async () => {}
    // 비밀번호를 해시하는 동안 다른 사람이 새 키를 낸다.
    const previous = { password: { hash: async () => (await replace(), 'x'), verify: async () => false } }
    const { auth, call, key } = await startAuth(db, { previous })
    const old = key()
    replace = () => auth.createSetupKey(() => undefined)
    expect(await call.post(FINISH, { key: old, ...SETUP })).toMatchObject({ status: 401, body: { reason: 'setup_key_invalid' } })
    expect(await count(db, 'user')).toBe(0)
  })

  it('keeps the plain key out of the database, the answers, the events and the queries', async () => {
    const db = await database()
    const queries = recordQueries()
    const { call, key, events, warnings, auth } = await startAuth(db)
    const secret = key()
    const answers = [
      await call.post(CHECK, { key: secret }),
      await call.post(FINISH, { key: secret, ...SETUP, username: '!', password: 'short' }),
      await call.post(FINISH, { key: `${secret.slice(0, -1)}!`, ...SETUP }),
      await call.post(FINISH, { key: secret, ...SETUP }),
      await call.post(FINISH, { key: secret, ...SETUP }),
      await auth.publicConfig(),
    ]
    const tables = await Promise.all(
      ['instance', 'user', 'account', 'session', 'one_time_link', 'verification'].map(
        async (t) => (await db.pool.query(`SELECT t::text FROM core."${t}" t`)).rows,
      ),
    )
    const everything = JSON.stringify([answers, tables, events, warnings, queries()])
    expect(queries().length).toBeGreaterThan(20)
    expect(events.map((e) => e.action)).toContain('auth.setup_completed')
    for (const form of [secret, secret.replaceAll('-', ''), secret.slice(0, 11), secret.toLowerCase()])
      expect(everything).not.toContain(form)
    expect(everything).not.toContain(PASSWORD)
  })

  it('reads the stored digest and compares it in the process, so the database never sees the guess', async () => {
    const db = await database()
    const { call } = await startAuth(db)
    const queries = recordQueries()
    const guess = '7KQ2M-9TX4C-HB6RN-3WYPD'
    expect((await call.post(CHECK, { key: guess })).status).toBe(401)
    expect(queries().length).toBeGreaterThan(0)
    for (const form of [guess, hashKey(guess)!.toString('hex'), JSON.stringify(hashKey(guess))])
      expect(queries().join()).not.toContain(form)
  })
})

describe('attempts on the setup key', () => {
  const wrong = { key: '00000-00000-00000-00000', ...SETUP }

  it('answers 429 after ten wrong keys from one address, and still accepts the right one', async () => {
    const { call, key } = await startAuth(await database())
    for (let i = 0; i < 10; i++) expect((await call.post(i % 2 ? CHECK : FINISH, wrong)).status).toBe(401)
    const blocked = await call.post(CHECK, wrong)
    expect(blocked).toMatchObject({ status: 429, body: { code: 'rate_limited', reason: 'too_many_attempts' } })
    expect(Number(blocked.headers['Retry-After'])).toBeGreaterThan(800)
    expect((await call.post(CHECK, wrong, { remoteAddress: '198.51.100.7' })).status).toBe(401)
    expect((await call.post(FINISH, { key: key(), ...SETUP })).status).toBe(200)
  })

  it('answers 429 after a hundred wrong keys on the whole server, and still accepts the right one', async () => {
    const { call, key } = await startAuth(await database())
    const all = await Promise.all(Array.from({ length: 120 }, (_, i) => call.post(CHECK, wrong, { remoteAddress: `198.51.100.${i}` })))
    expect(all.filter((r) => r.status === 401)).toHaveLength(100)
    expect(all.filter((r) => r.status === 429)).toHaveLength(20)
    expect((await call.post(FINISH, { key: key(), ...SETUP })).status).toBe(200)
  })

  it('does not count a right key with wrong fields', async () => {
    const { call, key } = await startAuth(await database())
    for (let i = 0; i < 12; i++) expect((await call.post(FINISH, { key: key(), ...SETUP, password: 'short' })).status).toBe(400)
    expect((await call.post(CHECK, wrong)).status).toBe(401)
  })
})

describe('the fields', () => {
  it('are judged only for the holder of the key', async () => {
    const { call, key } = await startAuth(await database())
    const bad = { organizationName: ' ', signInPolicy: 'password', username: 'A B', password: 'short' }
    const stranger = await call.post(FINISH, { key: '00000-00000-00000-00000', ...bad })
    expect(stranger.status).toBe(401)
    expect(stranger.body.errors).toBeUndefined()
    const owner = await call.post(FINISH, { key: key(), ...bad })
    expect(owner).toMatchObject({ status: 400, body: { code: 'validation_failed' } })
    expect(owner.body.errors.map((e: { path: string; code: string }) => [e.path, e.code])).toEqual([
      ['organizationName', 'required'],
      ['username', 'invalid_format'],
      ['password', 'too_short'],
    ])
    expect(owner.body.errors.every((e: { userMessage?: string }) => e.userMessage)).toBe(true)
  })

  it('need exactly one proof', async () => {
    const { call, key } = await startAuth(await database())
    for (const body of [undefined, null, 'text', [], {}, { key: 1 }, { key: key(), previousToken: 'x' }]) {
      expect((await call.post(CHECK, body)).status, JSON.stringify(body)).toBe(400)
    }
  })

  it('offer only the sign-in policies the server has', async () => {
    const { auth, call, key } = await startAuth(await database())
    expect((await auth.publicConfig()).auth.setup).toEqual({ required: true, signInPolicies: ['password'], previousToken: false })
    const refused = await call.post(FINISH, { key: key(), ...SETUP, signInPolicy: 'password_and_second_factor' })
    expect(refused).toMatchObject({ status: 400, body: { errors: [{ path: 'signInPolicy', code: 'not_allowed' }] } })
  })

  it('carry the answers of the service into the same transaction, closed by default', async () => {
    const db = await database()
    await db.owner.pool.query('CREATE TABLE public.setting (org_id uuid PRIMARY KEY, public_read boolean NOT NULL)')
    await db.owner.pool.query("SELECT core.enable_tenant_rls('public.setting')")
    const options = z.object({ publicRead: z.boolean().default(false) })
    let fail = true
    const { call, key } = await startAuth(db, {
      setup: {
        options,
        save: async (client, { orgId, options: answer }) => {
          await client.query('INSERT INTO public.setting (org_id, public_read) VALUES ($1, $2)', [
            orgId,
            (answer as z.output<typeof options>).publicRead,
          ])
          if (fail) throw new Error('service failed')
        },
      },
    })
    expect(await call.post(FINISH, { key: key(), ...SETUP, options: { publicRead: 'yes' } })).toMatchObject({
      status: 400,
      body: { errors: [{ path: 'options.publicRead' }] },
    })
    await expect(call.post(FINISH, { key: key(), ...SETUP })).rejects.toThrow('service failed')
    expect([await count(db, 'user'), await count(db, 'organization')]).toEqual([0, 0])
    fail = false
    expect((await call.post(FINISH, { key: key(), ...SETUP })).status).toBe(200)
    expect((await db.owner.pool.query('SELECT public_read FROM public.setting')).rows).toEqual([{ public_read: false }])
  })

  it('are not asked on a single-account server', async () => {
    const db = await database()
    const { auth, call, key } = await startAuth(db, { singleAccount: true })
    expect((await auth.publicConfig()).auth.singleAccount).toBe(true)
    const done = await call.post(FINISH, { key: key(), signInPolicy: 'password', password: PASSWORD })
    expect(done).toMatchObject({ status: 200, body: { user: { username: 'owner' } } })
    expect((await call.post('/api/auth/sign-in', { password: PASSWORD })).status).toBe(200)
    expect((await call.post('/api/auth/sign-in', { password: 'wrong wrong wrong' })).status).toBe(401)
  })
})

describe('before the setup is finished', () => {
  const api = [
    '/api/v1/orgs/default/notes',
    '/API/v1/notes',
    '//api/v1/notes',
    '/%61pi/v1/notes',
    '/api',
    '/api/configs',
    '/api/authx',
    '/%',
  ]

  it('every API answers 401, public reading included, and only the setup stays open', async () => {
    const { call, auth } = await startAuth(await database())
    for (const path of api) {
      expect((await call.get(path)).status, path).toBe(401)
      expect((await call.post(path)).status, path).toBe(401)
    }
    expect((await call.post('/mcp')).status).toBe(401)
    for (const path of ['/', '/setup', '/assets/app.js', '/health', '/ready', '/api/config']) {
      await expect(auth.gate({ method: 'GET', path, headers: {} }), path).resolves.toBeUndefined()
    }
    for (const path of ['/api/auth/session', '/api/auth/sign-in'])
      expect((await call.post(path, { login: 'a', password: 'b' })).status, path).not.toBe(200)
  })

  it('a service can close its own pages too', async () => {
    const { auth } = await startAuth(await database())
    const pages = (path: string) => !path.startsWith('/s/')
    await expect(auth.gate({ method: 'GET', path: '/S/note', headers: {} }, pages)).rejects.toMatchObject({ status: 401 })
    await expect(auth.gate({ method: 'GET', path: '/', headers: {} }, pages)).resolves.toBeUndefined()
  })

  it('the gate opens as soon as any process finishes the setup', async () => {
    const db = await database()
    const first = await startAuth(db)
    const second = await startAuth(db)
    expect((await first.call.get(api[0]!)).status).toBe(401)
    expect((await second.call.post(FINISH, { key: second.key(), ...SETUP })).status).toBe(200)
    expect((await first.call.get(api[0]!)).status).toBe(404)
    expect((await first.auth.publicConfig()).auth.setup).toEqual({ required: false })
  })

  it('never opens again, even when every account is deleted', async () => {
    const db = await database()
    await completedAuth(db)
    await db.pool.query('DELETE FROM core."user"')
    const again = await startAuth(db)
    expect(again.log).toEqual([])
    expect(await again.call.post(FINISH, { key: '00000-00000-00000-00000', ...SETUP })).toMatchObject({ status: 409 })
    await expect(again.auth.createSetupKey(() => undefined)).rejects.toThrow('이미')
    expect((await again.auth.publicConfig()).auth.setup).toEqual({ required: false })
  })

  it('takes a server that already has an account as finished', async () => {
    const db = await database()
    await db.pool.query(
      `INSERT INTO core."user" (id, username, name, email) VALUES ('0193a5c0-1111-7000-8000-000000000001', 'imported', 'x', 'x@x.test')`,
    )
    const { log, auth } = await startAuth(db)
    expect(log).toEqual([])
    expect((await auth.publicConfig()).auth.setup).toEqual({ required: false })
  })
})

describe('where the request came from', () => {
  const finish = async (config: object, opts: object) => {
    const { call, key } = await startAuth(await database(), {}, config)
    return call.post(FINISH, { key: key(), ...SETUP }, opts)
  }

  it('refuses http when the public address is https', async () => {
    const plain = { headers: { origin: 'http://stamp.example.com' } }
    expect(await finish({}, plain)).toMatchObject({ status: 403, body: { code: 'permission_denied', reason: 'https_required' } })
    expect((await finish({}, { headers: { origin: 'http://192.168.0.5:3000', host: '192.168.0.5:3000' } })).body.reason).toBe(
      'https_required',
    )
  })

  it('believes X-Forwarded-Proto only from TRUST_PROXY when there is no Origin', async () => {
    const proxied = { remoteAddress: '172.18.0.5', headers: { origin: '', 'x-forwarded-proto': 'https' } }
    expect((await finish({}, proxied)).body.reason).toBe('https_required')
    expect((await finish({ TRUST_PROXY: '10.0.0.0/8' }, proxied)).body.reason).toBe('https_required')
    expect((await finish({ TRUST_PROXY: '172.16.0.0/12' }, proxied)).status).toBe(200)
  })

  it('accepts http on a server whose public address is http', async () => {
    const http = { PUBLIC_URL: 'http://nas.local:3000' }
    const done = await finish(http, { headers: { origin: 'http://nas.local:3000', host: 'nas.local:3000' } })
    expect(done.status).toBe(200)
    expect(done.cookies.join()).not.toMatch(/secure/i)
  })

  it('refuses a page of another site', async () => {
    expect(await finish({}, { headers: { origin: 'https://evil.example' } })).toMatchObject({
      status: 403,
      body: { reason: 'cross_origin' },
    })
  })
})

describe('cloud', () => {
  it('prints no key and has no setup', async () => {
    const db = await database()
    const { auth, call, log } = await startAuth(db, {}, { DEPLOYMENT_MODE: 'cloud' })
    expect(log).toEqual([])
    expect((await auth.publicConfig()).auth.setup).toBeNull()
    for (const path of [CHECK, FINISH]) expect((await call.post(path, { key: '00000-00000-00000-00000', ...SETUP })).status).toBe(404)
    for (const path of ['/setup', '/Setup/', '/setup/x']) expect((await call.get(path)).status).toBe(404)
    await expect(auth.gate({ method: 'GET', path: '/setup', headers: {} })).rejects.toMatchObject({ status: 404 })
    await expect(auth.createSetupKey(() => undefined)).rejects.toThrow('cloud')
    expect((await db.pool.query('SELECT setup_key_hash FROM core.instance')).rows).toEqual([{ setup_key_hash: null }])
  })

  it('does not close its API waiting for a setup', async () => {
    const { auth } = await startAuth(await database(), {}, { DEPLOYMENT_MODE: 'cloud' })
    await expect(auth.gate({ method: 'GET', path: '/api/v1/notes', headers: {} })).resolves.toBeUndefined()
  })
})
