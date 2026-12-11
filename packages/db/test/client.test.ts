import { startPostgres, startStallingProxy } from '@sillplate/testing'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createDb } from '../src/index.ts'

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

// 유휴 연결이 서버 쪽에서 끊기면 pg-pool이 풀에 'error'를 낸다. 리스너가 없으면 처리되지 않은 오류로 프로세스가 죽는다.
describe('createDb idle client errors', () => {
  async function terminate(pid: number) {
    const admin = new pg.Client({ connectionString: server.url })
    await admin.connect()
    try {
      await admin.query('SELECT pg_terminate_backend($1)', [pid])
    } finally {
      await admin.end()
    }
  }

  async function idlePid(handle: ReturnType<typeof createDb>): Promise<number> {
    const { rows } = await handle.pool.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
    expect(handle.pool.idleCount).toBe(1)
    return rows[0]!.pid
  }

  it('reports the error to onError and reconnects on the next query', async () => {
    const onError = vi.fn()
    const handle = createDb({ DATABASE_URL: server.url, DATABASE_POOL_MAX: 2 }, { onError })
    try {
      const pid = await idlePid(handle)
      await terminate(pid)
      await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce())
      expect(onError.mock.calls[0]![0]).toMatchObject({ code: '57P01' })
      expect(handle.pool.totalCount).toBe(0)

      const next = await idlePid(handle)
      expect(next).not.toBe(pid)
    } finally {
      await handle.close()
    }
  })

  it('logs to console.error by default instead of crashing', async () => {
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
})
