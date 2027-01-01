import { startPostgres } from '@sillplate/testing'
import { getMigrations } from 'better-auth/db/migration'
import { withTenantClient } from '@sillplate/db'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEngine } from '../src/engine.ts'
import { rolesDatabase, SECRET, singleDatabase } from './helpers.ts'
import type { TestDb } from './helpers.ts'

let server: Awaited<ReturnType<typeof startPostgres>>
const open: TestDb[] = []
beforeAll(async () => {
  server = await startPostgres()
}, 180_000)
afterAll(async () => {
  for (const db of open) await db.close()
  await server?.stop()
})

const TABLES = [
  'account',
  'instance',
  'member',
  'one_time_link',
  'organization',
  'passkey',
  'recovery_code',
  'session',
  'totp',
  'used_challenge',
  'user',
  'verification',
]

describe.each([
  ['roles', rolesDatabase],
  ['single', singleDatabase],
] as const)('%s mode', (mode, create) => {
  let db: TestDb
  beforeAll(async () => {
    db = await create(server.url)
    open.push(db)
  }, 60_000)

  it('has every column Better Auth reads and writes', async () => {
    const engine = createEngine({ pool: db.owner.pool, publicUrl: 'https://a.example.com', secret: SECRET, cookiePrefix: 'test' })
    const { toBeCreated, toBeAdded } = await getMigrations(engine.options)
    expect({ toBeCreated, toBeAdded }).toEqual({ toBeCreated: [], toBeAdded: [] })
  })

  it('starts with one unfinished instance and no organization', async () => {
    const { rows } = await db.pool.query('SELECT setup_completed_at, setup_key_hash, adopted_at FROM core.instance')
    expect(rows).toEqual([{ setup_completed_at: null, setup_key_hash: null, adopted_at: null }])
    expect((await db.pool.query('SELECT FROM core.organization')).rowCount).toBe(0)
  })

  it('lets the app login use the tables, and keeps them out of the tenant role', async () => {
    for (const table of TABLES) await expect(db.pool.query(`SELECT FROM core."${table}"`)).resolves.toBeDefined()
    if (mode === 'single') return
    const ORG = '00000000-0000-7000-8000-000000000001'
    for (const table of TABLES) {
      await expect(
        withTenantClient(db.pool, ORG, (c) => c.query(`SELECT FROM core."${table}"`), mode),
        table,
      ).rejects.toThrow(/permission denied/)
    }
    await expect(db.pool.query('DELETE FROM core.instance')).rejects.toThrow(/permission denied/)
  })
})
