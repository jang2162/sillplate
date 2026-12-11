import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createTestDatabase, createTestPool, startPostgres, startStallingProxy } from '../src/index.ts'

let server: Awaited<ReturnType<typeof startPostgres>>

beforeAll(async () => {
  server = await startPostgres()
}, 180_000)

afterAll(async () => {
  await server?.stop()
})

describe('createTestPool', () => {
  it('end() resolves only after every connection has closed', async () => {
    const pool = createTestPool({ connectionString: await createTestDatabase(server.url), max: 3 })
    const closed = new Map<pg.PoolClient, boolean>()
    pool.on('connect', (client) => {
      closed.set(client, false)
      client.once('end', () => closed.set(client, true))
    })
    // 연결 셋을 동시에 붙잡아 풀에 클라이언트가 셋 생기게 한다.
    const clients = await Promise.all([pool.connect(), pool.connect(), pool.connect()])
    for (const client of clients) client.release()

    await pool.end()

    expect(closed.size).toBe(3)
    expect([...closed.values()]).toEqual([true, true, true])
  })

  // 서버가 멈추면 FIN이 오지 않아 소켓이 TCP 타임아웃까지 안 닫힌다. 상한(2초) 뒤 남은 소켓을 끊고 끝나야 한다.
  it('end() still resolves and closes every socket when the server stops responding', async () => {
    const proxy = await startStallingProxy(await createTestDatabase(server.url))
    try {
      const pool = createTestPool({ connectionString: proxy.url, max: 2 })
      const closed = trackClosed(pool)
      const clients = await Promise.all([pool.connect(), pool.connect()])
      for (const client of clients) client.release()
      proxy.stall()

      const started = Date.now()
      await pool.end()

      expect(Date.now() - started).toBeLessThan(5_000)
      expect([...closed.values()]).toEqual([true, true])
    } finally {
      await proxy.close()
    }
  }, 15_000)

  it('end(callback) calls back after every connection has closed', async () => {
    const pool = createTestPool({ connectionString: await createTestDatabase(server.url), max: 2 })
    const closed = trackClosed(pool)
    const clients = await Promise.all([pool.connect(), pool.connect()])
    for (const client of clients) client.release()

    const first = new Promise<Error | undefined>((resolve) => pool.end((err?: Error) => resolve(err)))
    // pg.Pool처럼 두 번째 end는 콜백에 오류를 넘긴다.
    const second = new Promise<Error | undefined>((resolve) => pool.end((err?: Error) => resolve(err)))

    expect(await first).toBeUndefined()
    expect([...closed.values()]).toEqual([true, true])
    expect((await second)?.message).toBe('Called end on pool more than once')
  })

  it('end() resolves on a pool that never connected', async () => {
    const pool = createTestPool({ connectionString: server.url })
    await expect(pool.end()).resolves.toBeUndefined()
  })

  // 연결이 서버 쪽에서 끊겨도 처리되지 않은 'error'로 테스트 프로세스가 죽지 않고, console.error에 연결마다 한 줄만 남아야 한다.
  it.each(['idle', 'checked out'] as const)('logs a lost %s connection instead of crashing', async (state) => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const url = await createTestDatabase(server.url)
    const pool = createTestPool({ connectionString: url, max: 2 })
    try {
      const client = await pool.connect()
      const pid = (await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid
      if (state === 'idle') client.release()
      const admin = new pg.Client({ connectionString: url })
      await admin.connect()
      await admin.query('SELECT pg_terminate_backend($1)', [pid])
      await admin.end()
      await vi.waitFor(() => expect(consoleError).toHaveBeenCalled())
      if (state === 'checked out') client.release()

      await vi.waitFor(() => expect(pool.totalCount).toBe(0))
      await expect(pool.query('SELECT 1')).resolves.toBeDefined()
      expect(consoleError).toHaveBeenCalledOnce()
      expect(consoleError.mock.calls[0]![0]).toContain('connection lost')
    } finally {
      consoleError.mockRestore()
      await pool.end()
    }
  })
})

/** 풀이 만든 클라이언트마다 소켓이 닫혔는지('end')를 기록한다. */
function trackClosed(pool: pg.Pool): Map<pg.PoolClient, boolean> {
  const closed = new Map<pg.PoolClient, boolean>()
  pool.on('connect', (client) => {
    closed.set(client, false)
    client.once('end', () => closed.set(client, true))
  })
  return closed
}
