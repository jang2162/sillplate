import { startPostgres } from '@sillplate/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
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
})
