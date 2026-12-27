import { startPostgres, startStallingProxy } from '@sillplate/testing'
import { sql } from 'kysely'
import type { Kysely } from 'kysely'
import { afterAll, beforeAll, describe, expect, expectTypeOf, it } from 'vitest'
import { coreDbSource, createDb, createProbeDb, databaseFailure, dbReadiness, runMigrations } from '../src/index.ts'
import type { DbHandle } from '../src/index.ts'
import { asAdmin, rolesDatabase } from './helpers.ts'

let server: Awaited<ReturnType<typeof startPostgres>>
beforeAll(async () => {
  server = await startPostgres()
}, 180_000)
afterAll(async () => {
  await server?.stop()
})

const errorOf = async (run: Promise<unknown>) =>
  run.then(
    () => {
      throw new Error('expected a failure')
    },
    (e: unknown) => e,
  )
const quiet = { onError: () => undefined }

describe('databaseFailure', () => {
  it('a full pool is unavailable, through wrappers too', async () => {
    const h = createDb({ DATABASE_URL: server.url, DATABASE_POOL_MAX: 1 }, { ...quiet, connectionTimeoutMs: 100 })
    const held = await h.pool.connect()
    const err = await errorOf(h.db.transaction().execute((trx) => sql`SELECT 1`.execute(trx)))
    expect(databaseFailure(err)).toBe('unavailable')
    expect(databaseFailure(new Error('Failed query', { cause: err }))).toBe('unavailable')
    held.release()
    await h.close()
  })

  it.each([
    ['a closed port', () => 'postgres://u:p@127.0.0.1:1/x'],
    ['an unknown host', () => 'postgres://u:p@db.invalid/x'],
    ['a missing unix socket', () => 'postgres://u:p@/x?host=/tmp/no-such-dir'],
  ])('%s is unavailable', async (_name, url) => {
    const h = createDb({ DATABASE_URL: url(), DATABASE_POOL_MAX: 1 }, quiet)
    expect(databaseFailure(await errorOf(h.pool.query('SELECT 1')))).toBe('unavailable')
    await h.close()
  })

  it('a server that never answers the connection is unavailable', async () => {
    const proxy = await startStallingProxy(server.url)
    proxy.stall()
    const h = createDb({ DATABASE_URL: proxy.url, DATABASE_POOL_MAX: 1 }, { ...quiet, connectionTimeoutMs: 200 })
    expect(databaseFailure(await errorOf(h.pool.query('SELECT 1')))).toBe('unavailable')
    await h.close()
    await proxy.close()
  })

  it('a connection killed during a query is interrupted', async () => {
    const h = createDb({ DATABASE_URL: server.url, DATABASE_POOL_MAX: 1 }, quiet)
    const client = await h.pool.connect()
    const { pid } = (await client.query('SELECT pg_backend_pid() AS pid')).rows[0]
    const running = errorOf(client.query('SELECT pg_sleep(20)'))
    await asAdmin(server.url, (admin) => admin.query('SELECT pg_terminate_backend($1)', [pid]))
    expect(databaseFailure(await running)).toBe('interrupted')
    // 이미 끊긴 연결에 보낸 것도 앞 문장이 어디까지 갔는지 모른다.
    expect(databaseFailure(await errorOf(client.query('SELECT 1')))).toBe('interrupted')
    client.release(true)
    await h.close()
  })

  it('a server that stops answering a query is interrupted', async () => {
    const proxy = await startStallingProxy(server.url)
    const h = createDb({ DATABASE_URL: proxy.url, DATABASE_POOL_MAX: 1 }, { ...quiet, queryTimeoutMs: 100 })
    await h.pool.query('SELECT 1')
    proxy.stall()
    expect(databaseFailure(await errorOf(h.pool.query('SELECT 1')))).toBe('interrupted')
    await h.close()
    await proxy.close()
  }, 15_000)

  it('answers from the server and unrelated errors are null', async () => {
    const h = createDb({ DATABASE_URL: server.url, DATABASE_POOL_MAX: 1 }, { ...quiet, queryTimeoutMs: 100 })
    expect(databaseFailure(await errorOf(h.pool.query('SELECT 1/0')))).toBeNull()
    expect(databaseFailure(await errorOf(h.pool.query('SELECT pg_sleep(2)')))).toBeNull()
    await h.close()
    expect(databaseFailure(await errorOf(fetch('http://127.0.0.1:1/')))).toBeNull()
    expect(databaseFailure(undefined)).toBeNull()
    const loop = new Error('a')
    loop.cause = loop
    expect(databaseFailure(loop)).toBeNull()
  })
})

describe('createProbeDb and dbReadiness', () => {
  const run = (checks: ReturnType<typeof dbReadiness>) =>
    Promise.allSettled(checks.map((c) => c.check())).then((r) => r.map((x) => x.status))

  it('answers while the request pool is full, and counts service migrations', async () => {
    const h = await rolesDatabase(server.url, 1)
    const probe = createProbeDb({ DATABASE_URL: h.url })
    const held = await h.pool.connect()
    let pending = 1
    const service = { pending: async () => pending }
    expect(await run(dbReadiness(probe.pool, [coreDbSource], { service }))).toEqual(['fulfilled', 'rejected'])
    pending = 0
    expect(await run(dbReadiness(probe.pool, [coreDbSource], { service }))).toEqual(['fulfilled', 'fulfilled'])
    // 서버 쪽 제한을 접속할 때 보내지 않는다. 받지 않는 풀러 뒤에서도 붙어야 한다.
    expect((await probe.pool.query('SHOW statement_timeout')).rows).toEqual([{ statement_timeout: '0' }])
    await expect(runMigrations({ pool: probe.pool, sources: [coreDbSource] })).rejects.toThrow('마이그레이션을 실행할 수 없습니다')
    held.release()
    await probe.close()
    await h.close()
  })

  it('takes the table types of the service', async () => {
    type Tables = { note: { id: number } }
    const probe = createProbeDb<Tables>({ DATABASE_URL: server.url })
    const handle = createDb<Tables>({ DATABASE_URL: server.url, DATABASE_POOL_MAX: 1 })
    expectTypeOf(probe.db).toEqualTypeOf<Kysely<Tables>>()
    expectTypeOf(handle).toEqualTypeOf<DbHandle<Tables>>()
    expectTypeOf(createProbeDb({ DATABASE_URL: server.url }).db).toEqualTypeOf<Kysely<unknown>>()
    expect(probe.db.selectFrom('note').select('id').compile().sql).toBe('select "id" from "note"')
    // 0.2.1에서 쓰던 단언도 그대로 컴파일된다.
    expect((createDb({ DATABASE_URL: server.url, DATABASE_POOL_MAX: 1 }) as Omit<DbHandle, 'db'> & { db: Kysely<Tables> }).db).toBeDefined()
    await Promise.all([probe.close(), handle.close()])
  })

  it('fails within two seconds when the server stops answering, and recovers', async () => {
    const proxy = await startStallingProxy(server.url)
    const probe = createProbeDb({ DATABASE_URL: proxy.url })
    const [db] = dbReadiness(probe.pool, [])
    await db!.check()
    proxy.stall()
    const started = Date.now()
    await expect(db!.check()).rejects.toThrow()
    await expect(db!.check()).rejects.toThrow()
    expect(Date.now() - started).toBeLessThan(3_500)
    expect(probe.pool.totalCount).toBe(0)
    await probe.close()
    await proxy.close()
  }, 15_000)
})
