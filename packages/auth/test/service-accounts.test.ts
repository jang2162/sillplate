import type pg from 'pg'
import { enterTenantClient, getDbMode, withTenantClient } from '@sillplate/db'
import { DEFAULT_ORG_ID } from '@sillplate/config'
import { problems } from '@sillplate/http'
import { startPostgres } from '@sillplate/testing'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { AuthOptions, CreatedAccount } from '../src/auth.ts'
import { runAuthCommand } from '../src/cli.ts'
import { completedAuth, PASSWORD, rolesDatabase, SETUP, silentAuth, singleDatabase, startAuth } from './helpers.ts'
import type { TestDb } from './helpers.ts'

let server: Awaited<ReturnType<typeof startPostgres>>
let open: TestDb[] = []
/** 시험이 가운데서 떨어져도 놓아야 하는 연결. 쥐고 있으면 DB를 닫는 것이 끝나지 않는다. */
const held = new Set<pg.PoolClient>()
beforeAll(async () => {
  server = await startPostgres()
}, 180_000)
afterEach(async () => {
  for (const client of held) client.release(true)
  held.clear()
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

const SIGN_IN = '/api/auth/sign-in'

/** 서비스가 여는 트랜잭션. `end`를 부를 때까지 열려 있다. */
async function begin(db: TestDb) {
  const client = await db.pool.connect()
  held.add(client)
  await client.query('BEGIN')
  return {
    client,
    async end(how: 'COMMIT' | 'ROLLBACK') {
      await client.query(how)
      held.delete(client)
      client.release()
    },
  }
}
async function within<T>(db: TestDb, work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const tx = await begin(db)
  try {
    const result = await work(tx.client)
    await tx.end('COMMIT')
    return result
  } catch (e) {
    await tx.end('ROLLBACK')
    throw e
  }
}
const people = async (db: TestDb) =>
  (
    await db.owner.pool.query(
      `SELECT u.username, u.email, u.email_verified, u.email_sign_in, u.name, u.role, m.role AS member
       FROM core."user" u LEFT JOIN core.member m ON m.user_id = u.id ORDER BY u.created_at, u.username`,
    )
  ).rows
/** 그 질의가 다른 트랜잭션을 기다리게 될 때까지. */
const waiting = (db: TestDb) =>
  vi.waitFor(async () => {
    const { rowCount } = await db.owner.pool.query(
      `SELECT FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    )
    expect(rowCount).toBeGreaterThan(0)
  })

describe('createAccount in the service’s transaction', () => {
  it('makes an account that signs in with its username and its unverified email', async () => {
    const db = await database()
    const { auth, call } = await completedAuth(db)
    const made = await within(db, (client) =>
      auth.createAccount(client, { username: 'Mia', email: ' Mia@Example.com ', name: '미아', password: PASSWORD }),
    )
    expect(made).toEqual({ id: expect.any(String), username: 'mia' })
    expect((await people(db))[1]).toEqual({
      username: 'mia',
      email: 'mia@example.com',
      email_verified: false,
      email_sign_in: true,
      name: '미아',
      role: 'user',
      member: 'member',
    })
    for (const login of ['mia', 'MIA@example.com']) {
      expect((await call.post(SIGN_IN, { login, password: PASSWORD })).body).toMatchObject({
        status: 'signed_in',
        user: { id: made.id, email: 'mia@example.com' },
      })
    }
  })

  it('leaves nothing behind when the transaction is rolled back', async () => {
    const db = await database()
    const { auth, call } = await completedAuth(db)
    const tx = await begin(db)
    const { id } = await auth.createAccount(tx.client, { username: 'mia', email: 'mia@example.com', password: PASSWORD })
    await tx.end('ROLLBACK')
    for (const table of ['core."user" WHERE id', 'core.account WHERE user_id', 'core.member WHERE user_id']) {
      expect((await db.owner.pool.query(`SELECT FROM ${table} = $1`, [id])).rowCount).toBe(0)
    }
    expect((await call.post(SIGN_IN, { login: 'mia', password: PASSWORD })).status).toBe(401)
    // 이름과 이메일도 다시 쓸 수 있다.
    await within(db, (client) => auth.createAccount(client, { username: 'mia', email: 'mia@example.com', password: PASSWORD }))
  })

  it('shares one commit with the rows of the service, in both database modes', async () => {
    for (const make of [rolesDatabase, singleDatabase]) {
      const db = await database(make)
      await db.owner.pool.query(
        `CREATE TABLE public.person (org_id uuid NOT NULL, user_id uuid PRIMARY KEY REFERENCES core."user" (id), handle text NOT NULL UNIQUE)`,
      )
      await db.owner.pool.query(`SELECT core.enable_tenant_rls('public.person')`)
      const { auth } = await completedAuth(db)
      const mode = (await getDbMode(db.pool))!
      const join = (username: string, handle: string) =>
        within(db, async (client) => {
          const { id } = await auth.createAccount(client, { username, password: PASSWORD })
          await enterTenantClient(client, DEFAULT_ORG_ID, mode)
          await client.query('INSERT INTO person (org_id, user_id, handle) VALUES ($1, $2, $3)', [DEFAULT_ORG_ID, id, handle])
        })
      await join('mia', '미아')
      await expect(join('jun', '미아')).rejects.toMatchObject({ code: '23505' }) // 서비스의 줄이 실패하면 계정도 없다.
      expect((await people(db)).map((p) => p.username)).toEqual(['owner.one', 'mia'])
    }
  })

  it('lets one of two people who take the same username or email at once', async () => {
    const db = await database()
    const { auth } = await completedAuth(db)
    const same = [
      { one: { username: 'mia', email: 'a@example.com' }, two: { username: 'mia', email: 'b@example.com' }, reason: 'username_taken' },
      { one: { username: 'jun', email: 'c@example.com' }, two: { username: 'juno', email: 'C@example.com' }, reason: 'email_taken' },
    ]
    for (const { one, two, reason } of same) {
      const [first, second] = [await begin(db), await begin(db)]
      await auth.createAccount(first.client, { ...one, password: PASSWORD })
      const late = auth.createAccount(second.client, { ...two, password: PASSWORD }).catch((e: unknown) => e)
      await waiting(db)
      await first.end('COMMIT')
      expect(await late).toMatchObject({ status: 409, code: 'conflict', reason })
      // 트랜잭션은 죽지 않았다. 서비스가 이어서 할 수 있다.
      expect((await second.client.query('SELECT 1 AS alive')).rows).toEqual([{ alive: 1 }])
      await second.end('ROLLBACK')
    }
    expect(await people(db)).toHaveLength(3)
  })

  it('gives the name to the second person when the first one gives up', async () => {
    const db = await database()
    const { auth } = await completedAuth(db)
    const [first, second] = [await begin(db), await begin(db)]
    await auth.createAccount(first.client, { username: 'mia', email: 'mia@example.com', password: PASSWORD })
    const late = auth.createAccount(second.client, { username: 'mia', email: 'mia@example.com', password: PASSWORD })
    await waiting(db)
    await first.end('ROLLBACK')
    expect((await late).username).toBe('mia')
    await second.end('COMMIT')
    expect(await people(db)).toHaveLength(2)
  })

  it('finds a username for a service that does not ask for one', async () => {
    const db = await database()
    const { auth } = await completedAuth(db)
    const make = (input: { usernameHint?: string; email?: string }) =>
      within(db, (client) => auth.createAccount(client, { ...input, password: PASSWORD })).then((a) => a.username)
    expect(await make({ usernameHint: 'Mia', email: 'x1@example.com' })).toBe('mia')
    expect(await make({ usernameHint: 'mia', email: 'x2@example.com' })).toBe('mia-2')
    expect(await make({ usernameHint: '준호', email: 'junho@example.com' })).toBe('junho') // 규칙에 안 맞으면 이메일의 앞부분
    expect(await make({ email: 'junho@example.org' })).toBe('junho-2')
    // 동시에 같은 이름을 받으려 해도 뒤의 사람은 다음 번호를 받는다.
    const [first, second] = [await begin(db), await begin(db)]
    await auth.createAccount(first.client, { email: 'sora@example.com', password: PASSWORD })
    const late = auth.createAccount(second.client, { email: 'sora@example.org', password: PASSWORD })
    await waiting(db)
    await first.end('COMMIT')
    expect((await late).username).toBe('sora-2')
    await second.end('COMMIT')
  })

  it('applies the same rules as the setup, before it touches the database', async () => {
    const db = await database()
    const { auth } = await completedAuth(db)
    const errors = async (input: object) => {
      const e = await within(db, (client) => auth.createAccount(client, { password: PASSWORD, ...input })).catch((e: unknown) => e)
      return (e as { status: number; errors: { path: string; code: string; userMessage: string }[] }).errors.map((f) => [f.path, f.code])
    }
    expect(await errors({ username: 'a b' })).toEqual([['username', 'invalid_format']])
    expect(await errors({})).toEqual([['username', 'required']])
    expect(await errors({ username: 'mia', email: 'not-an-email' })).toEqual([['email', 'invalid_format']])
    expect(await errors({ username: 'mia', password: 'short' })).toEqual([['password', 'too_short']])
    expect(await errors({ email: 'mia-long@example.com', password: 'my mia-long password' })).toEqual([['password', 'contains_name']])
    expect(await people(db)).toHaveLength(1)
  })

  it('takes a verified email, a role and the organizations it is given', async () => {
    const db = await database()
    const { auth } = await completedAuth(db)
    await within(db, (client) =>
      auth.createAccount(client, {
        username: 'mia',
        email: 'mia@example.com',
        emailVerified: true,
        password: PASSWORD,
        role: 'admin',
        organizations: [],
      }),
    )
    expect((await people(db))[1]).toMatchObject({ email_verified: true, role: 'admin', member: null })
  })

  it('hands over the hash only while the service still writes its old tables', async () => {
    const db = await database()
    await db.owner.pool.query('CREATE TABLE public.old_login (user_id uuid PRIMARY KEY, hash text NOT NULL)')
    await db.owner.pool.query(`GRANT ALL ON public.old_login TO PUBLIC`)
    const savePassword = vi.fn()
    const moving = await completedAuth(db, { previous: { savePassword } })
    savePassword.mockClear()
    const made = await within(db, async (client) => {
      const account = await moving.auth.createAccount(client, { username: 'mia', password: PASSWORD })
      await client.query('INSERT INTO old_login VALUES ($1, $2)', [account.id, account.passwordHash])
      return account
    })
    expect(savePassword).not.toHaveBeenCalled() // 서비스의 줄이 아직 없을 때다.
    const { rows } = await db.owner.pool.query('SELECT hash, password FROM old_login JOIN core.account USING (user_id)')
    expect(rows).toEqual([{ hash: made.passwordHash, password: made.passwordHash }])
    const moved = silentAuth(db)
    expect(Object.keys(await within(db, (client) => moved.createAccount(client, { username: 'jun', password: PASSWORD })))).toEqual([
      'id',
      'username',
    ])
  })

  it('is refused before the first setup and where there is only one account', async () => {
    const db = await database()
    const fresh = silentAuth(db)
    await expect(within(db, (client) => fresh.createAccount(client, { username: 'mia', password: PASSWORD }))).rejects.toMatchObject({
      status: 409,
      reason: 'setup_required',
    })
    const single = await completedAuth(await database(), { singleAccount: true })
    await expect(
      within(open.at(-1)!, (client) => single.auth.createAccount(client, { username: 'mia', password: PASSWORD })),
    ).rejects.toThrow('singleAccount')
  })
})

describe('saveAccount', () => {
  const TABLE = `CREATE TABLE public.person (org_id uuid NOT NULL, user_id uuid PRIMARY KEY REFERENCES core."user" (id), handle text NOT NULL UNIQUE, role text NOT NULL)`

  /** 계정마다 서비스의 줄이 있어야 하는 서버. */
  async function withPeople(make = rolesDatabase) {
    const db = await database(make)
    await db.owner.pool.query(TABLE)
    await db.owner.pool.query('CREATE TABLE public.old_login (user_id uuid PRIMARY KEY, hash text NOT NULL)')
    await db.owner.pool.query('GRANT INSERT ON public.old_login TO PUBLIC')
    await db.owner.pool.query('REVOKE ALL ON public.old_login FROM app_user').catch(() => undefined) // single 모드에는 없는 역할이다.
    await db.owner.pool.query(`SELECT core.enable_tenant_rls('public.person')`)
    const saved: CreatedAccount[] = []
    const saveAccount: AuthOptions['saveAccount'] = async (client, account) => {
      saved.push(account)
      if (account.username === 'taken') throw problems.conflict({ reason: 'handle_taken', detail: 'The handle is taken.' })
      // 조직별이 아닌 표에 먼저 쓰고, 조직으로 좁혀 나머지를 쓴다.
      await client.query('INSERT INTO old_login (user_id, hash) VALUES ($1, $2)', [account.id, account.passwordHash ?? 'none'])
      await enterTenantClient(client, account.orgId!, (await getDbMode(db.pool))!)
      await client.query('INSERT INTO person (org_id, user_id, handle, role) VALUES ($1, $2, $3, $4)', [
        account.orgId,
        account.id,
        account.username,
        account.organizationRole,
      ])
    }
    // single 모드에서는 표의 주인도 조직으로 좁혀야 줄이 보인다.
    const rows = async () =>
      withTenantClient(
        db.pool,
        DEFAULT_ORG_ID,
        async (client) => (await client.query('SELECT handle, role FROM person ORDER BY handle')).rows,
        (await getDbMode(db.pool))!,
      )
    return { db, saveAccount, saved, rows }
  }

  it('is told about the first administrator and about the ones a command makes', async () => {
    for (const make of [rolesDatabase, singleDatabase]) {
      const { db, saveAccount, saved, rows } = await withPeople(make)
      const order: string[] = []
      const { auth, done } = await completedAuth(db, {
        saveAccount: (client, account) => {
          order.push('account')
          return saveAccount!(client, account)
        },
        setup: { save: async () => void order.push('setup') },
      })
      expect(saved).toEqual([
        { id: done.body.user.id, username: 'owner.one', role: 'admin', orgId: DEFAULT_ORG_ID, organizationRole: 'owner' },
      ])
      const out: string[] = []
      expect(
        await runAuthCommand(
          auth,
          { name: 'admin create', username: 'second' },
          { out: (l) => out.push(l), err: (l) => out.push(l), askNewPassword: async () => PASSWORD },
        ),
      ).toBe(0)
      expect(order).toEqual(['account', 'setup', 'account'])
      expect(await rows()).toEqual([
        { handle: 'owner.one', role: 'owner' },
        { handle: 'second', role: 'admin' },
      ])
    }
  })

  it('may save the answers of the first setup in the same organization afterwards', async () => {
    for (const make of [rolesDatabase, singleDatabase]) {
      const { db, saveAccount, rows } = await withPeople(make)
      await completedAuth(db, {
        saveAccount,
        setup: { save: (client, { orgId }) => client.query(`UPDATE person SET handle = 'renamed' WHERE org_id = $1`, [orgId]) },
      })
      expect(await rows()).toEqual([{ handle: 'renamed', role: 'owner' }])
    }
  })

  it('gets the hash only while the service still writes its old tables', async () => {
    const { db, saveAccount, saved } = await withPeople()
    const moving = await completedAuth(db, { saveAccount, previous: { savePassword: async () => undefined } })
    await moving.auth.createAdmin({ username: 'second', password: PASSWORD })
    const { rows } = await db.owner.pool.query('SELECT hash, password FROM old_login JOIN core.account USING (user_id)')
    expect(rows).toHaveLength(2)
    for (const { hash, password } of rows) expect(hash).toBe(password)
    await silentAuth(db, { saveAccount }).createAdmin({ username: 'third', password: PASSWORD })
    expect(saved.at(-1)).not.toHaveProperty('passwordHash')
  })

  it('is told when a command finishes the first setup', async () => {
    const { db, saveAccount, rows } = await withPeople()
    await silentAuth(db, { saveAccount }).createAdmin({ username: 'first', password: PASSWORD })
    expect(await rows()).toEqual([{ handle: 'first', role: 'owner' }])
  })

  it('takes the account back when the service cannot save it', async () => {
    const { db, saveAccount, rows } = await withPeople()
    const { auth, log } = await startAuth(db, { saveAccount })
    const err: string[] = []
    const create = (username: string) =>
      runAuthCommand(
        auth,
        { name: 'admin create', username },
        { out: () => undefined, err: (l) => err.push(l), askNewPassword: async () => PASSWORD },
      )
    expect(await create('taken')).toBe(1)
    expect(err).toEqual(['The handle is taken.'])
    expect(await people(db)).toEqual([])
    expect(log.join('\n')).toContain('/setup#') // 첫 설정도 끝나지 않았다.
    expect(await create('first')).toBe(0)
    expect(await create('taken')).toBe(1)
    expect((await people(db)).map((p) => p.username)).toEqual(['first'])
    expect(await rows()).toHaveLength(1)
  })

  it('gets no organization where the server has no default one', async () => {
    const db = await database()
    const seen: CreatedAccount[] = []
    const cloud = silentAuth(db, { saveAccount: async (_client, account) => void seen.push(account) }, { DEPLOYMENT_MODE: 'cloud' })
    await cloud.createAdmin({ username: 'operator', password: PASSWORD })
    expect(seen).toMatchObject([{ username: 'operator', orgId: null, organizationRole: null }])
  })
})

describe('revokeRecoveryLink', () => {
  it('ends the link of one person and says whether there was one', async () => {
    const { auth, call, done, events } = await completedAuth(await database())
    await auth.createAdmin({ username: 'second', password: PASSWORD })
    const mine = await auth.createRecoveryLink('owner.one')
    const other = await auth.createRecoveryLink('second')
    const userId: string = done.body.user.id
    expect(await auth.revokeRecoveryLink(userId)).toBe(true)
    expect(events.at(-1)).toMatchObject({ action: 'auth.recovery_link_revoked', user: { id: userId, username: 'owner.one' } })
    const count = events.length
    expect(await auth.revokeRecoveryLink(userId)).toBe(false)
    expect(events).toHaveLength(count)
    const check = (key: string) => call.post('/api/auth/recover/check', { key })
    expect((await check(mine.key)).body.reason).toBe('recovery_key_invalid')
    expect((await check(other.key)).status).toBe(200)
    expect((await check((await auth.createRecoveryLink('owner.one')).key)).status).toBe(200)
  })

  it('wins against the person who is using the link, or loses to them, but never both', async () => {
    const { auth, call, done } = await completedAuth(await database())
    const { key } = await auth.createRecoveryLink(SETUP.username)
    const [used, revoked] = await Promise.all([
      call.post('/api/auth/recover', { key, password: 'another long sentence here' }),
      auth.revokeRecoveryLink(done.body.user.id),
    ])
    expect([used.status === 204, revoked].filter(Boolean)).toHaveLength(1)
  })
})
