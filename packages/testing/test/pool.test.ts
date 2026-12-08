import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDatabase, createTestPool, startPostgres } from '../src/index.ts'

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

  it('end() resolves on a pool that never connected', async () => {
    const pool = createTestPool({ connectionString: server.url })
    await expect(pool.end()).resolves.toBeUndefined()
  })
})
