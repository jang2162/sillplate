import { startPostgres, startStallingProxy } from '@sillplate/testing'
import { sql } from 'kysely'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createDb } from '../src/index.ts'
import type { DbHandle } from '../src/index.ts'

let server: Awaited<ReturnType<typeof startPostgres>>
beforeAll(async () => {
  server = await startPostgres()
}, 180_000)
afterAll(async () => {
  await server?.stop()
})

describe('createDb close', () => {
  it('ends the pool even when only the pool was used', async () => {
    const handle = createDb({ DATABASE_URL: server.url, DATABASE_POOL_MAX: 2 })
    await handle.pool.query('SELECT 1')
    await handle.close()
    expect(handle.pool.ended).toBe(true)
  })

  it('ends the pool once after Kysely ran a query', async () => {
    const handle = createDb({ DATABASE_URL: server.url, DATABASE_POOL_MAX: 2 })
    await handle.db.selectNoFrom((eb) => eb.val(1).as('one')).execute()
    await expect(handle.close()).resolves.toBeUndefined()
    expect(handle.pool.ended).toBe(true)
  })

  // 닫은 직후 서버를 내려도 열린 연결이 서버의 종료 오류를 받지 않게, 소켓이 다 닫힌 뒤에 끝나야 한다.
  it('resolves only after every connection has closed', async () => {
    const handle = createDb({ DATABASE_URL: server.url, DATABASE_POOL_MAX: 2 })
    const closed = new Map<pg.PoolClient, boolean>()
    handle.pool.on('connect', (client) => {
      closed.set(client, false)
      client.once('end', () => closed.set(client, true))
    })
    const clients = await Promise.all([handle.pool.connect(), handle.pool.connect()])
    for (const client of clients) client.release()
    await handle.db.selectNoFrom((eb) => eb.val(1).as('one')).execute()

    await handle.close()

    expect(closed.size).toBe(2)
    expect([...closed.values()]).toEqual([true, true])
  })

  // 서버가 멈추면 FIN이 오지 않는다. SIGTERM 종료가 여기서 멈추지 않게 상한(2초) 뒤 남은 소켓을 끊고 끝나야 한다.
  it('still resolves and closes every socket when the server stops responding', async () => {
    const proxy = await startStallingProxy(server.url)
    try {
      const handle = createDb({ DATABASE_URL: proxy.url, DATABASE_POOL_MAX: 2 })
      const closed = new Map<pg.PoolClient, boolean>()
      handle.pool.on('connect', (client) => {
        closed.set(client, false)
        client.once('end', () => closed.set(client, true))
      })
      const clients = await Promise.all([handle.pool.connect(), handle.pool.connect()])
      for (const client of clients) client.release()
      proxy.stall()

      const started = Date.now()
      await handle.close()

      expect(Date.now() - started).toBeLessThan(5_000)
      expect([...closed.values()]).toEqual([true, true])
    } finally {
      await proxy.close()
    }
  }, 15_000)
})

// 연결이 서버 쪽에서 끊기면(DB 재시작, pg_terminate_backend) pg가 클라이언트에, pg-pool이 풀에 'error'를 낸다.
// 리스너가 없으면 처리되지 않은 오류로 프로세스가 죽는다. 쉬고 있는 연결과 빌려 간 연결(트랜잭션, pool.connect()) 모두 해당한다.
describe('createDb connection errors', () => {
  async function terminate(pid: number) {
    const admin = new pg.Client({ connectionString: server.url })
    await admin.connect()
    try {
      await admin.query('SELECT pg_terminate_backend($1)', [pid])
    } finally {
      await admin.end()
    }
  }

  /** pid의 세션이 pg_sleep을 실행 중일 때까지 기다린다. 쿼리 실행 중에 끊는 경우를 재현하려고 쓴다. */
  async function waitUntilSleeping(pid: number) {
    const admin = new pg.Client({ connectionString: server.url })
    await admin.connect()
    try {
      await vi.waitFor(async () => {
        const { rows } = await admin.query<{ state: string; query: string }>('SELECT state, query FROM pg_stat_activity WHERE pid = $1', [
          pid,
        ])
        expect(rows[0]).toMatchObject({ state: 'active', query: expect.stringContaining('pg_sleep') })
      })
    } finally {
      await admin.end()
    }
  }

  async function idlePid(handle: DbHandle): Promise<number> {
    const { rows } = await handle.pool.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
    expect(handle.pool.idleCount).toBe(1)
    return rows[0]!.pid
  }

  /** 끊긴 클라이언트가 풀에서 빠지고, 다음 쿼리는 새 연결로 성공하며, 오류는 한 번만 알렸는지 본다. */
  async function expectRecovered(handle: DbHandle, pid: number, onError: ReturnType<typeof vi.fn>) {
    await vi.waitFor(() => expect(handle.pool.totalCount).toBe(0))
    expect(await idlePid(handle)).not.toBe(pid)
    expect(onError).toHaveBeenCalledOnce()
    expect(Object.hasOwn(onError.mock.calls[0]![0] as object, 'client')).toBe(false)
  }

  // 빌려 간 동안의 오류 객체는 쿼리 호출자와 같을 수 있다. pg-pool이 붙인 것이 아닌 `client` 속성은 남겨야 한다.
  it('keeps a client property that pg-pool did not attach', async () => {
    const onError = vi.fn()
    const handle = createDb({ DATABASE_URL: server.url, DATABASE_POOL_MAX: 2 }, { onError })
    try {
      const client = await handle.pool.connect()
      client.emit('error', Object.assign(new Error('boom'), { client: 'caller data' }))
      client.release()
      expect(onError.mock.calls[0]![0]).toMatchObject({ client: 'caller data' })
    } finally {
      await handle.close()
    }
  })

  it('reports an idle connection error to onError and reconnects on the next query', async () => {
    const onError = vi.fn()
    const handle = createDb({ DATABASE_URL: server.url, DATABASE_POOL_MAX: 2 }, { onError })
    try {
      const pid = await idlePid(handle)
      await terminate(pid)
      await vi.waitFor(() => expect(onError).toHaveBeenCalled())
      expect(onError.mock.calls[0]![0]).toMatchObject({ code: '57P01' })
      await expectRecovered(handle, pid, onError)
    } finally {
      await handle.close()
    }
  })

  it('logs an idle connection error to console.error by default instead of crashing', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const handle = createDb({ DATABASE_URL: server.url, DATABASE_POOL_MAX: 2 })
    try {
      const pid = await idlePid(handle)
      await terminate(pid)
      await vi.waitFor(() => expect(consoleError).toHaveBeenCalledOnce())
      expect(consoleError.mock.calls[0]![0]).toContain('57P01')

      expect(await idlePid(handle)).not.toBe(pid)
    } finally {
      consoleError.mockRestore()
      await handle.close()
    }
  })

  it('survives a connection lost while a transaction query is running', async () => {
    const onError = vi.fn()
    const handle = createDb({ DATABASE_URL: server.url, DATABASE_POOL_MAX: 2 }, { onError })
    try {
      let pid = 0
      const started = Promise.withResolvers<void>()
      const running = handle.db.transaction().execute(async (trx) => {
        pid = (await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(trx)).rows[0]!.pid
        started.resolve()
        await sql`SELECT pg_sleep(5)`.execute(trx)
      })
      // terminate()를 기다리는 사이에 reject되므로 결과를 먼저 받아 둔다(안 그러면 처리되지 않은 rejection이 된다).
      const outcome = running.then(
        () => undefined,
        (err: unknown) => err,
      )
      await started.promise
      await waitUntilSleeping(pid)
      await terminate(pid)

      expect(await outcome).toBeInstanceOf(Error)
      await expectRecovered(handle, pid, onError)
    } finally {
      await handle.close()
    }
  })

  it('survives a connection lost between queries of a transaction', async () => {
    const onError = vi.fn()
    const handle = createDb({ DATABASE_URL: server.url, DATABASE_POOL_MAX: 2 }, { onError })
    try {
      let pid = 0
      const running = handle.db.transaction().execute(async (trx) => {
        pid = (await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(trx)).rows[0]!.pid
        await terminate(pid)
        // 다음 쿼리를 보내기 전에, 빌려 간 상태에서 오류가 온 것을 확인한다.
        await vi.waitFor(() => expect(onError).toHaveBeenCalled())
        await sql`SELECT 1`.execute(trx)
      })

      await expect(running).rejects.toThrow()
      await expectRecovered(handle, pid, onError)
    } finally {
      await handle.close()
    }
  })

  it('survives a connection lost while checked out with pool.connect()', async () => {
    const onError = vi.fn()
    const handle = createDb({ DATABASE_URL: server.url, DATABASE_POOL_MAX: 2 }, { onError })
    try {
      const client = await handle.pool.connect()
      const pid = (await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid
      await terminate(pid)
      await vi.waitFor(() => expect(onError).toHaveBeenCalled())
      expect(onError.mock.calls[0]![0]).toMatchObject({ code: '57P01' })
      client.release()

      await expectRecovered(handle, pid, onError)
    } finally {
      await handle.close()
    }
  })
})
