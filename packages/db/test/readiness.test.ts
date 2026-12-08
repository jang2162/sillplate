import { createTestDatabase, startPostgres } from '@sillplate/testing'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { coreDbSource, dbReadiness, runMigrations } from '../src/index.ts'

let server: Awaited<ReturnType<typeof startPostgres>>
beforeAll(async () => {
  server = await startPostgres()
}, 180_000)
afterAll(async () => {
  await server?.stop()
})

describe('dbReadiness', () => {
  it('fails migrations check on a fresh database, passes after runMigrations', async () => {
    const pool = new pg.Pool({ connectionString: await createTestDatabase(server.url), max: 2 })
    try {
      const [db, migrations] = dbReadiness(pool, [coreDbSource])
      expect([db.name, migrations.name]).toEqual(['db', 'migrations'])
      await expect(db.check()).resolves.toBeUndefined()
      await expect(migrations.check()).rejects.toThrow()
      await runMigrations({ pool, sources: [coreDbSource] })
      await expect(db.check()).resolves.toBeUndefined()
      await expect(migrations.check()).resolves.toBeUndefined()
    } finally {
      await pool.end()
    }
  })
})
