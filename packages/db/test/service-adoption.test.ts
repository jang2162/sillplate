import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTestAppLogin, createTestDatabase, createTestPool, startPostgres, startStallingProxy } from '@sillplate/testing'
import { Kysely, PostgresDialect, sql } from 'kysely'
import { Migrator } from 'kysely/migration'
import pg from 'pg'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  assertMigrationsApplied,
  coreDbSource,
  createDb,
  dbReadiness,
  ensureDbMode,
  getDbMode,
  getMigrationStatus,
  runMigrations,
  withSystem,
  withTenant,
} from '../src/index.ts'
import type { MigrationSource } from '../src/index.ts'

const ORG_A = '00000000-0000-7000-8000-00000000000a'
const ORG_B = '00000000-0000-7000-8000-00000000000b'

let server: Awaited<ReturnType<typeof startPostgres>>
const cleanups: (() => Promise<unknown>)[] = []

beforeAll(async () => {
  server = await startPostgres()
}, 180_000)
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn()
})
afterAll(async () => {
  await server?.stop()
})

function open(url: string, max = 5) {
  const pool = createTestPool({ connectionString: url, max })
  cleanups.push(() => pool.end())
  return { pool, db: new Kysely<any>({ dialect: new PostgresDialect({ pool }) }) }
}

/** 서버에 역할이 하나도 없는 상태에서 시작해야 하므로 맨 앞에 둔다. */
describe('role creation on a shared server', () => {
  it('several databases can create the roles at the same time', async () => {
    const urls: string[] = []
    for (let i = 0; i < 8; i++) urls.push(await createTestDatabase(server.url))
    const pools = urls.map((url) => open(url, 1).pool)
    await Promise.all(pools.map((pool) => pool.query('SELECT 1')))
    const results = await Promise.allSettled(pools.map((pool) => ensureDbMode(pool)))
    expect(results).toEqual(pools.map(() => ({ status: 'fulfilled', value: 'roles' })))
  })
})

describe('core.grant_tenant_access', () => {
  it('lets withTenant work on a populated table before RLS is on', async () => {
    const { pool, db } = open(await createTestDatabase(server.url))
    await pool.query('CREATE TABLE public.doc (id bigserial PRIMARY KEY, body text)')
    await pool.query("INSERT INTO public.doc (body) VALUES ('old')")
    await runMigrations({ pool, sources: [coreDbSource] })
    await pool.query(`ALTER TABLE public.doc ADD COLUMN org_id uuid DEFAULT '${ORG_A}'`)
    const read = () => withTenant(db, ORG_A, (trx) => trx.selectFrom('doc').select('body').execute(), 'roles')
    await expect(read()).rejects.toThrow(/permission denied/)

    await pool.query("SELECT core.grant_tenant_access('public.doc')")
    expect(await read()).toEqual([{ body: 'old' }])
    // serial 열의 시퀀스 권한도 있어야 넣을 수 있다.
    await withTenant(db, ORG_A, (trx) => trx.insertInto('doc').values({ body: 'new', org_id: ORG_A }).execute(), 'roles')

    await pool.query('ALTER TABLE public.doc ALTER COLUMN org_id DROP DEFAULT, ALTER COLUMN org_id SET NOT NULL')
    await pool.query("SELECT core.enable_tenant_rls('public.doc')")
    expect(await read()).toHaveLength(2)
    expect(await withTenant(db, ORG_B, (trx) => trx.selectFrom('doc').selectAll().execute(), 'roles')).toEqual([])
  })

  it('refuses a table without org_id', async () => {
    const { pool } = open(await createTestDatabase(server.url))
    await runMigrations({ pool, sources: [coreDbSource] })
    await pool.query('CREATE TABLE public.users (id uuid PRIMARY KEY, password_hash text)')
    await expect(pool.query("SELECT core.grant_tenant_access('public.users')")).rejects.toThrow('org_id 열이 없습니다')
  })

  it('does nothing in single mode', async () => {
    const admin = open(server.url).pool
    await admin.query("CREATE ROLE adopt_single LOGIN PASSWORD 'pw'")
    await admin.query('CREATE DATABASE adopt_single OWNER adopt_single')
    const url = new URL(server.url)
    url.username = 'adopt_single'
    url.password = 'pw'
    url.pathname = '/adopt_single'
    const { pool, db } = open(url.toString())
    await runMigrations({ pool, sources: [coreDbSource] })
    expect(await getDbMode(pool)).toBe('single')
    await pool.query('CREATE TABLE public.doc (id int, org_id uuid)')
    await pool.query("SELECT core.grant_tenant_access('public.doc')")
    expect(await withTenant(db, ORG_A, (trx) => trx.selectFrom('doc').selectAll().execute(), 'single')).toEqual([])
    await expect(pool.query("SELECT core.grant_app_login('adopt_single')")).rejects.toThrow('roles 모드')
  })
})

describe('app login', () => {
  it('can serve but cannot read tenant rows outside withTenant', async () => {
    const url = await createTestDatabase(server.url)
    const owner = open(url)
    const migrator = (db: Kysely<any>) => {
      const m = new Migrator({
        db,
        provider: {
          getMigrations: async () => ({
            '0001_doc': {
              up: async (d) => {
                await sql`CREATE TABLE public.doc (id int PRIMARY KEY, org_id uuid NOT NULL)`.execute(d)
                await sql`SELECT core.enable_tenant_rls('public.doc')`.execute(d)
              },
            },
          }),
        },
        migrationTableSchema: 'public',
      })
      return {
        name: 'svc',
        migrate: async () => {
          const { error } = await m.migrateToLatest()
          if (error) throw error
        },
        pending: async () => (await m.getMigrations()).filter((x) => !x.executedAt).length,
      }
    }
    await runMigrations({ pool: owner.pool, sources: [coreDbSource], service: migrator(owner.db) })
    await withSystem(
      owner.db,
      (trx) =>
        trx
          .insertInto('doc')
          .values([
            { id: 1, org_id: ORG_A },
            { id: 2, org_id: ORG_B },
          ])
          .execute(),
      'roles',
    )

    const login = await createTestAppLogin(url)
    await owner.pool.query(`GRANT SELECT ON public.kysely_migration TO ${login.role}`)
    const app = open(login.url)
    expect(await getDbMode(app.pool)).toBe('roles')
    await assertMigrationsApplied({ pool: app.pool, sources: [coreDbSource], service: migrator(app.db), command: 'x' })
    for (const check of dbReadiness(app.pool, [coreDbSource])) await check.check()

    const ids = (trx: Kysely<any>) => trx.selectFrom('doc').select('id').orderBy('id').execute()
    expect(await withTenant(app.db, ORG_A, ids, 'roles')).toEqual([{ id: 1 }])
    expect(await withSystem(app.db, ids, 'roles')).toEqual([{ id: 1 }, { id: 2 }])
    // withTenant를 빠뜨린 쿼리가 시험에서 드러난다.
    await expect(ids(app.db)).rejects.toThrow(/permission denied/)
  })

  it('refuses a login that bypasses RLS', async () => {
    const { pool } = open(await createTestDatabase(server.url))
    await runMigrations({ pool, sources: [coreDbSource] })
    await expect(pool.query('SELECT core.grant_app_login(current_user::regrole)')).rejects.toThrow('RLS를 우회')
  })
})

describe('an older app on a newer schema', () => {
  async function source(major: number, count: number, extra: Partial<MigrationSource> = {}): Promise<MigrationSource> {
    const dir = await mkdtemp(join(tmpdir(), 'sillplate-ahead-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))
    for (let i = 1; i <= count; i++) await writeFile(join(dir, `000${i}_f.sql`), `SELECT ${major}, ${i};`)
    return { name: 'pkg', dir, major, ...extra }
  }

  it('starts and stays ready, but migrate refuses', async () => {
    const { pool } = open(await createTestDatabase(server.url))
    await runMigrations({ pool, sources: [await source(0, 2)] })
    const old = [await source(0, 1)]
    await assertMigrationsApplied({ pool, sources: old, command: 'x' })
    for (const check of dbReadiness(pool, old)) await check.check()
    const status = await getMigrationStatus({ pool, sources: old })
    expect(status.pending).toEqual([])
    expect(status.ahead).toEqual([{ package: 'pkg', version: 2, name: '0002_f.sql' }])
    await expect(runMigrations({ pool, sources: old })).rejects.toThrow('적용된 마이그레이션 파일이 없습니다: pkg 0002_f.sql')
  })

  it('still refuses a changed file and still reports pending files', async () => {
    const { pool } = open(await createTestDatabase(server.url))
    await runMigrations({ pool, sources: [await source(0, 1)] })
    const changed = await source(0, 1)
    await writeFile(join(changed.dir, '0001_f.sql'), 'SELECT 9;')
    await expect(getMigrationStatus({ pool, sources: [changed] })).rejects.toThrow('바뀌었습니다')
    await expect(assertMigrationsApplied({ pool, sources: [await source(0, 2)], command: 'x' })).rejects.toThrow('1건')
  })

  it('accepts the next major only', async () => {
    const { pool } = open(await createTestDatabase(server.url))
    await runMigrations({ pool, sources: [await source(0, 1)] })
    await runMigrations({ pool, sources: [await source(1, 2, { baseline: 1, requires: { major: 0, version: 1 } })] })
    const old = [await source(0, 1)]
    await assertMigrationsApplied({ pool, sources: old, command: 'x' })
    await expect(runMigrations({ pool, sources: old })).rejects.toThrow('더 새로운 버전')
    await runMigrations({ pool, sources: [await source(2, 1, { baseline: 1, requires: { major: 1, version: 2 } })] })
    await expect(assertMigrationsApplied({ pool, sources: old, command: 'x' })).rejects.toThrow('더 새로운 버전')
  })
})

describe('createDb timeouts', () => {
  it('cancels a slow query on the server and keeps the connection', async () => {
    const handle = createDb({ DATABASE_URL: server.url, DATABASE_POOL_MAX: 1 }, { queryTimeoutMs: 200 })
    cleanups.push(() => handle.close())
    const pid = async () => (await handle.pool.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
    const before = await pid()
    expect(typeof before).toBe('number')
    await expect(handle.db.transaction().execute((trx) => sql`SELECT pg_sleep(5)`.execute(trx))).rejects.toMatchObject({ code: '57014' })
    expect(await pid()).toBe(before)
    await expect(handle.pool.query('SELECT pg_sleep(5)')).rejects.toMatchObject({ code: '57014' })
  })
})

describe('createDb timeouts when the server hangs', () => {
  it('fails the transaction, drops the connection and never returns it to the pool', async () => {
    const proxy = await startStallingProxy(server.url)
    cleanups.push(() => proxy.close())
    const handle = createDb({ DATABASE_URL: proxy.url, DATABASE_POOL_MAX: 1 }, { queryTimeoutMs: 100, onError: () => undefined })
    cleanups.push(() => handle.close())
    const started = Date.now()
    await expect(
      handle.db.transaction().execute(async (trx) => {
        await sql`SELECT 1`.execute(trx)
        proxy.stall()
        await sql`SELECT 2`.execute(trx)
      }),
    ).rejects.toThrow('Connection terminated') // Kysely는 이어서 실패한 ROLLBACK의 오류를 던진다.
    expect(Date.now() - started).toBeLessThan(3_000)
    await expect.poll(() => handle.pool.totalCount).toBe(0)
  }, 15_000)

  it('gives up connecting', async () => {
    const proxy = await startStallingProxy(server.url)
    cleanups.push(() => proxy.close())
    proxy.stall()
    const handle = createDb({ DATABASE_URL: proxy.url, DATABASE_POOL_MAX: 1 }, { connectionTimeoutMs: 200, onError: () => undefined })
    cleanups.push(() => handle.close())
    await expect(handle.pool.query('SELECT 1')).rejects.toThrow(/timeout/i)
  }, 15_000)

  it('refuses to run migrations on a pool with a query limit', async () => {
    const handle = createDb({ DATABASE_URL: server.url, DATABASE_POOL_MAX: 2 }, { queryTimeoutMs: 1000 })
    cleanups.push(() => handle.close())
    await expect(runMigrations({ pool: handle.pool, sources: [] })).rejects.toThrow('queryTimeoutMs')
  })
})

it('connects with a password from PGPASSWORD that is not percent-encoded', async () => {
  const admin = open(server.url).pool
  const password = 'p@ss/w:o#r?d%20$'
  await admin.query(`CREATE ROLE raw_pw LOGIN PASSWORD ${pg.escapeLiteral(password)}`)
  const url = new URL(server.url)
  url.username = 'raw_pw'
  url.password = ''
  vi.stubEnv('PGPASSWORD', password)
  cleanups.push(async () => vi.unstubAllEnvs())
  const handle = createDb({ DATABASE_URL: url.toString(), DATABASE_POOL_MAX: 1 })
  cleanups.push(() => handle.close())
  expect((await handle.pool.query('SELECT current_user AS u')).rows).toEqual([{ u: 'raw_pw' }])
})
