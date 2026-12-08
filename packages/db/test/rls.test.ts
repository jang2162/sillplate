import { randomBytes, randomUUID } from 'node:crypto'
import { createTestDatabase, createTestPool, startPostgres } from '@sillplate/testing'
import { Kysely, PostgresDialect, sql } from 'kysely'
import pg from 'pg'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { coreDbSource, getDbMode, runMigrations, withSystem, withTenant } from '../src/index.ts'
import type { DbMode } from '../src/index.ts'

let server: Awaited<ReturnType<typeof startPostgres>>
const cleanups: (() => Promise<void>)[] = []

beforeAll(async () => {
  server = await startPostgres()
}, 180_000)

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn()
})

afterAll(async () => {
  await server?.stop()
})

type Handle = { pool: pg.Pool; db: Kysely<any>; mode: DbMode }

/** URL의 DB에 core 마이그레이션을 적용하고 `public.doc`에 RLS를 건다. */
async function setup(url: string, opts: { max?: number } = {}): Promise<Handle> {
  const pool = createTestPool({ connectionString: url, max: opts.max ?? 5 })
  // Kysely는 쿼리를 한 번도 안 했으면 destroy()에서 풀을 닫지 않는다. 풀을 직접 닫는다.
  cleanups.push(async () => {
    if (!pool.ended) await pool.end()
  })
  const db = new Kysely<any>({ dialect: new PostgresDialect({ pool }) })
  await runMigrations({ pool, sources: [coreDbSource] })
  await pool.query('CREATE TABLE public.doc (id uuid PRIMARY KEY, org_id uuid NOT NULL)')
  await pool.query("SELECT core.enable_tenant_rls('public.doc')")
  const mode = await getDbMode(pool)
  if (!mode) throw new Error('db mode not recorded')
  return { pool, db, mode }
}

const orgA = randomUUID()
const orgB = randomUUID()
const docA = randomUUID()
const docB = randomUUID()

async function seed({ db, mode }: Handle): Promise<void> {
  await withSystem(
    db,
    (trx) =>
      trx
        .insertInto('doc')
        .values([
          { id: docA, org_id: orgA },
          { id: docB, org_id: orgB },
        ])
        .execute(),
    mode,
  )
}

const countDocs = async (trx: Kysely<any>) => Number((await sql<{ n: string }>`SELECT count(*) AS n FROM doc`.execute(trx)).rows[0]?.n)

/** 테넌트 A의 트랜잭션에서 B의 행을 읽고 바꾸고 넣을 수 없어야 한다. */
async function expectIsolated(h: Handle): Promise<void> {
  const { db, mode } = h
  expect(await withTenant(db, orgA, countDocs, mode)).toBe(1)
  expect(await withTenant(db, orgA, (trx) => trx.selectFrom('doc').select('id').execute(), mode)).toEqual([{ id: docA }])

  const updated = await withTenant(
    db,
    orgA,
    (trx) => trx.updateTable('doc').set({ id: randomUUID() }).where('id', '=', docB).executeTakeFirst(),
    mode,
  )
  expect(updated.numUpdatedRows).toBe(0n)
  const deleted = await withTenant(db, orgA, (trx) => trx.deleteFrom('doc').where('id', '=', docB).executeTakeFirst(), mode)
  expect(deleted.numDeletedRows).toBe(0n)

  await expect(
    withTenant(db, orgA, (trx) => trx.insertInto('doc').values({ id: randomUUID(), org_id: orgB }).execute(), mode),
  ).rejects.toThrow(/row-level security/)
  // 자기 행을 다른 조직으로 옮기는 것도 막힌다(WITH CHECK).
  await expect(
    withTenant(db, orgA, (trx) => trx.updateTable('doc').set({ org_id: orgB }).where('id', '=', docA).execute(), mode),
  ).rejects.toThrow(/row-level security/)
  expect(await withSystem(db, countDocs, mode)).toBe(2)
}

describe('roles mode', () => {
  it('superuser database picks roles mode', async () => {
    const h = await setup(await createTestDatabase(server.url))
    expect(h.mode).toBe('roles')
    const roles = await h.pool.query(
      "SELECT rolname, rolbypassrls, rolcanlogin FROM pg_roles WHERE rolname IN ('app_owner', 'app_user', 'app_system') ORDER BY rolname",
    )
    expect(roles.rows).toEqual([
      { rolname: 'app_owner', rolbypassrls: false, rolcanlogin: false },
      { rolname: 'app_system', rolbypassrls: true, rolcanlogin: false },
      { rolname: 'app_user', rolbypassrls: false, rolcanlogin: false },
    ])
    // core 파일이 만든 객체의 소유자는 app_owner다.
    const owner = await h.pool.query(
      "SELECT pg_get_userbyid(proowner) AS owner FROM pg_proc WHERE oid = 'core.enable_tenant_rls(regclass)'::regprocedure",
    )
    expect(owner.rows[0].owner).toBe('app_owner')
    const usage = await h.pool.query(
      "SELECT has_schema_privilege('app_user', 'core', 'USAGE') AS u, has_schema_privilege('app_system', 'core', 'USAGE') AS s",
    )
    expect(usage.rows[0]).toEqual({ u: true, s: true })
    // 정책에 app.system 우회 조건이 없다.
    const policy = await h.pool.query(
      "SELECT qual, with_check FROM pg_policies WHERE tablename = 'doc' AND policyname = 'tenant_isolation'",
    )
    expect(policy.rows).toHaveLength(1)
    expect(JSON.stringify(policy.rows[0])).not.toContain('app.system')
  })

  it('tenant cannot read another tenant', async () => {
    const h = await setup(await createTestDatabase(server.url))
    await seed(h)
    await expectIsolated(h)
  })

  it('no org set sees nothing', async () => {
    // 연결 하나만 쓰게 해서, 앞선 withTenant가 남긴 세션 상태가 있어도 막히는지 본다.
    const h = await setup(await createTestDatabase(server.url), { max: 1 })
    await seed(h)
    expect(await withTenant(h.db, orgA, countDocs, h.mode)).toBe(1)
    const n = await h.db.transaction().execute(async (trx) => {
      await sql`SET LOCAL ROLE app_user`.execute(trx)
      return countDocs(trx)
    })
    expect(n).toBe(0)
  })

  it('app.system does not bypass RLS in roles mode', async () => {
    const h = await setup(await createTestDatabase(server.url))
    await seed(h)
    const plain = await h.db.transaction().execute(async (trx) => {
      await sql`SET LOCAL ROLE app_user`.execute(trx)
      await sql`SELECT set_config('app.system', 'on', true)`.execute(trx)
      return countDocs(trx)
    })
    expect(plain).toBe(0)
    const tenant = await withTenant(
      h.db,
      orgA,
      async (trx) => {
        await sql`SELECT set_config('app.system', 'on', true)`.execute(trx)
        return trx.selectFrom('doc').select('org_id').execute()
      },
      h.mode,
    )
    expect(tenant).toEqual([{ org_id: orgA }])
  })

  it('enable_tenant_rls is idempotent', async () => {
    const h = await setup(await createTestDatabase(server.url))
    await h.pool.query("SELECT core.enable_tenant_rls('public.doc')")
    await h.pool.query("SELECT core.enable_tenant_rls('public.doc')")
    const policies = await h.pool.query("SELECT policyname FROM pg_policies WHERE tablename = 'doc'")
    expect(policies.rows).toEqual([{ policyname: 'tenant_isolation' }])
    const flags = await h.pool.query("SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'public.doc'::regclass")
    expect(flags.rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true })
    await seed(h)
    await expectIsolated(h)
  })

  it('withTenant rejects an org id that is not a uuid', async () => {
    const h = await setup(await createTestDatabase(server.url))
    for (const bad of ['', 'not-a-uuid', `${orgA}'; SELECT 1; --`, `${orgA} `]) {
      await expect(withTenant(h.db, bad, countDocs, h.mode)).rejects.toThrow(TypeError)
    }
  })

  it('rejects a mode mismatch that would run as a role bypassing RLS', async () => {
    // 슈퍼유저 로그인에 single을 넘기면 SET ROLE 없이 슈퍼유저로 돌아 FORCE RLS도 무시된다.
    const h = await setup(await createTestDatabase(server.url))
    await seed(h)
    let ran = false
    const touch = async () => {
      ran = true
    }
    await expect(withTenant(h.db, orgA, touch, 'single')).rejects.toThrow('RLS를 우회하는 역할')
    await expect(withSystem(h.db, touch, 'single')).rejects.toThrow('RLS를 우회하는 역할')
    expect(ran).toBe(false)
  })

  it('tables with serial columns accept inserts from tenant and system transactions', async () => {
    const h = await setup(await createTestDatabase(server.url))
    await h.pool.query('CREATE TABLE public.ticket (id bigserial PRIMARY KEY, org_id uuid NOT NULL)')
    await h.pool.query("SELECT core.enable_tenant_rls('public.ticket')")
    await withTenant(h.db, orgA, (trx) => trx.insertInto('ticket').values({ org_id: orgA }).execute(), h.mode)
    await withSystem(h.db, (trx) => trx.insertInto('ticket').values({ org_id: orgB }).execute(), h.mode)
    expect(await withTenant(h.db, orgA, (trx) => trx.selectFrom('ticket').select('org_id').execute(), h.mode)).toEqual([{ org_id: orgA }])
  })
})

describe('single mode', () => {
  it('non-superuser without CREATEROLE gets single mode with the same isolation', async () => {
    const suffix = randomBytes(6).toString('hex')
    const role = `test_single_${suffix}`
    const dbName = `test_single_db_${suffix}`
    const password = randomBytes(12).toString('hex')
    const admin = new pg.Client({ connectionString: server.url })
    await admin.connect()
    // 이름과 비밀번호는 위에서 만든 [a-z0-9_]뿐이라 그대로 써도 안전하다.
    await admin.query(`CREATE ROLE ${role} LOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB PASSWORD '${password}'`)
    await admin.query(`CREATE DATABASE ${dbName} OWNER ${role}`)
    cleanups.push(async () => {
      await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`)
      await admin.query(`DROP ROLE IF EXISTS ${role}`)
      await admin.end()
    })

    const url = new URL(server.url)
    url.username = role
    url.password = password
    url.pathname = `/${dbName}`
    // 연결 하나만 써서 아래의 세션 단위 app.system이 withTenant와 같은 연결에 남게 한다.
    const h = await setup(url.toString(), { max: 1 })
    expect(h.mode).toBe('single')

    const policy = await h.pool.query("SELECT qual FROM pg_policies WHERE tablename = 'doc' AND policyname = 'tenant_isolation'")
    expect(policy.rows[0].qual).toContain('app.system')

    await seed(h)
    await expectIsolated(h)

    // 테이블 소유자라도 FORCE RLS 때문에 조직 없이는 아무것도 못 본다.
    expect(await h.db.transaction().execute(countDocs)).toBe(0)
    // 연결에 세션 단위로 app.system이 켜져 있어도 withTenant는 자기 조직만 본다.
    await h.pool.query("SELECT set_config('app.system', 'on', false)")
    expect(await withTenant(h.db, orgA, countDocs, h.mode)).toBe(1)
    await h.pool.query('RESET app.system')

    const all = await withSystem(h.db, (trx) => trx.selectFrom('doc').select('org_id').execute(), h.mode)
    expect(all.map((r) => r.org_id).sort()).toEqual([orgA, orgB].sort())
  })
})
