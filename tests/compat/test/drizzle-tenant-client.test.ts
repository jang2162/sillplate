import { randomUUID } from 'node:crypto'
import { coreDbSource, createDb, runMigrations, withSystemClient, withTenantClient } from '@sillplate/db'
import type { DbHandle } from '@sillplate/db'
import { createTestDatabase, startPostgres } from '@sillplate/testing'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { pgTable, text, uuid } from 'drizzle-orm/pg-core'
import { afterAll, beforeAll, expect, it } from 'vitest'

const doc = pgTable('doc', { id: uuid().primaryKey(), orgId: uuid('org_id').notNull(), body: text().notNull() })
const [orgA, orgB] = [randomUUID(), randomUUID()]

let server: Awaited<ReturnType<typeof startPostgres>>
let h: DbHandle
beforeAll(async () => {
  server = await startPostgres()
  h = createDb({ DATABASE_URL: await createTestDatabase(server.url), DATABASE_POOL_MAX: 2 })
  await runMigrations({ pool: h.pool, sources: [coreDbSource] })
  await h.pool.query('CREATE TABLE doc (id uuid PRIMARY KEY, org_id uuid NOT NULL, body text NOT NULL)')
  await h.pool.query("SELECT core.enable_tenant_rls('public.doc')")
  const rows = [orgA, orgB].map((orgId) => ({ id: randomUUID(), orgId, body: 'x' }))
  await withSystemClient(h.pool, (client) => drizzle({ client }).insert(doc).values(rows), 'roles')
}, 180_000)
afterAll(async () => {
  await h?.close()
  await server?.stop()
})

it('Drizzle queries on the tenant client see and change one organization only', async () => {
  const seen = await withTenantClient(h.pool, orgA, (client) => drizzle({ client }).select({ orgId: doc.orgId }).from(doc), 'roles')
  expect(seen).toEqual([{ orgId: orgA }])
  const changed = await withTenantClient(
    h.pool,
    orgA,
    (client) => drizzle({ client }).update(doc).set({ body: 'changed' }).where(eq(doc.orgId, orgB)).returning(),
    'roles',
    { isolationLevel: 'repeatable read' },
  )
  expect(changed).toEqual([])
})

it('a Drizzle error rolls the transaction back', async () => {
  const twice = withTenantClient(
    h.pool,
    orgA,
    async (client) => {
      const row = { id: randomUUID(), orgId: orgA, body: 'new' }
      await drizzle({ client }).insert(doc).values(row)
      await drizzle({ client }).insert(doc).values(row)
    },
    'roles',
  )
  await expect(twice).rejects.toThrow()
  expect(await withTenantClient(h.pool, orgA, (client) => drizzle({ client }).select().from(doc), 'roles')).toHaveLength(1)
})
