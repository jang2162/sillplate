import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { startPostgres } from '@sillplate/testing'
import { sql } from 'kysely'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { enterTenantClient, withAllOrgs, withSystem, withSystemClient, withTenant, withTenantClient } from '../src/index.ts'
import type { TenantOptions } from '../src/index.ts'
import { asAdmin, rolesDatabase, singleDatabase } from './helpers.ts'
import type { Migrated } from './helpers.ts'

let server: Awaited<ReturnType<typeof startPostgres>>
let open: Migrated[] = []
beforeAll(async () => {
  server = await startPostgres()
}, 180_000)
afterEach(async () => {
  for (const h of open) await h.close()
  open = []
})
afterAll(async () => {
  await server?.stop()
})

const orgA = randomUUID()
const orgB = randomUUID()

async function withDocs(h: Migrated): Promise<Migrated> {
  open.push(h)
  await h.pool.query('CREATE TABLE public.doc (id serial PRIMARY KEY, org_id uuid NOT NULL, body text NOT NULL)')
  await h.pool.query("SELECT core.enable_tenant_rls('public.doc')")
  await withSystemClient(h.pool, (c) => c.query('INSERT INTO doc (org_id, body) VALUES ($1, $3), ($2, $3)', [orgA, orgB, ' x ']), h.mode)
  return h
}

const state = "SELECT current_setting('role') AS role, coalesce(current_setting('app.system', true), '') AS system"

describe.each([
  ['roles', rolesDatabase],
  ['single', singleDatabase],
] as const)('%s mode', (name, create) => {
  it('withTenantClient isolates one org and leaves nothing on the connection', async () => {
    const h = await withDocs(await create(server.url, 1))
    expect(h.mode).toBe(name)
    const read = () => withTenantClient(h.pool, orgA, async (c) => (await c.query('SELECT org_id FROM doc')).rows, h.mode)
    expect(await read()).toEqual([{ org_id: orgA }])
    // Kysely와 같은 답이다.
    expect(await withTenant(h.db, orgA, (trx) => trx.selectFrom('doc').select('org_id').execute(), h.mode)).toEqual(await read())

    const changed = await withTenantClient(h.pool, orgA, (c) => c.query('UPDATE doc SET body = $1 WHERE org_id = $2', ['no', orgB]), h.mode)
    expect(changed.rowCount).toBe(0)
    await expect(
      withTenantClient(h.pool, orgA, (c) => c.query('INSERT INTO doc (org_id, body) VALUES ($1, $2)', [orgB, 'no']), h.mode),
    ).rejects.toThrow(/row-level security/)

    const after = await h.pool.query(`${state}, coalesce(current_setting('app.org_id', true), '') AS org`)
    expect(after.rows).toEqual([{ role: 'none', system: '', org: '' }])
  })

  it('enterTenantClient narrows an open transaction to one org, and refuses or hides rows outside one', async () => {
    const h = await withDocs(await create(server.url, 1))
    const client = await h.pool.connect()
    const seen = async () => (await client.query('SELECT org_id FROM doc')).rows
    try {
      await client.query('BEGIN')
      await enterTenantClient(client, orgA, h.mode)
      expect(await seen()).toEqual([{ org_id: orgA }])
      await client.query('COMMIT')
      // 트랜잭션 밖에서는 SET LOCAL이 듣지 않는다. roles의 슈퍼유저 로그인은 거절되고, single은 아무 행도 보지 못한다.
      const outside = enterTenantClient(client, orgA, h.mode).then(seen)
      if (name === 'roles') await expect(outside).rejects.toThrow('RLS를 우회')
      else expect(await outside).toEqual([])
    } finally {
      client.release()
    }
  })

  it('runs `before` as the login, in the same transaction, before the role and the org are set', async () => {
    const h = await withDocs(await create(server.url, 1))
    const login = (await h.pool.query('SELECT current_user AS who')).rows[0].who
    const who = `SELECT current_user AS who, coalesce(current_setting('app.org_id', true), '') AS org, pg_current_xact_id()::text AS tx`
    for (const run of [
      (before: TenantOptions['before'], after: () => void) =>
        withTenantClient(h.pool, orgA, async (c) => (after(), (await c.query(who)).rows[0]), h.mode, { before }),
      (before: TenantOptions['before'], after: () => void) =>
        withTenant(h.db, orgA, async (trx) => (after(), (await sql<any>`${sql.raw(who)}`.execute(trx)).rows[0]), h.mode, { before }),
    ]) {
      const order: string[] = []
      let first: any
      const inside = await run(
        async (client) => {
          order.push('before')
          first = (await client.query(`${who}, $1::int AS n`, [7])).rows[0]
        },
        () => order.push('fn'),
      )
      expect(order).toEqual(['before', 'fn'])
      expect(first).toMatchObject({ who: login, org: '', n: 7 })
      expect(inside).toMatchObject({ who: name === 'roles' ? 'app_user' : login, org: orgA, tx: first.tx })

      const refused = new Error('the session ended')
      const fn = vi.fn()
      await expect(run(() => Promise.reject(refused), fn)).rejects.toBe(refused)
      expect(fn).not.toHaveBeenCalled()
      expect((await h.pool.query(state)).rows).toEqual([{ role: 'none', system: '' }])
    }
  })

  it('withSystemClient sees every org, and a thrown error rolls back', async () => {
    const h = await withDocs(await create(server.url, 1))
    const count = () => withSystemClient(h.pool, async (c) => (await c.query('SELECT FROM doc')).rowCount, h.mode)
    expect(await count()).toBe(2)
    const boom = new Error('boom')
    await expect(
      withSystemClient(
        h.pool,
        async (c) => {
          await c.query('DELETE FROM doc')
          throw boom
        },
        h.mode,
      ),
    ).rejects.toBe(boom)
    expect(await count()).toBe(2)
  })

  it('reads one snapshot with repeatable read', async () => {
    const h = await withDocs(await create(server.url))
    const add = () => withSystem(h.db, (trx) => trx.insertInto('doc').values({ org_id: orgA, body: 'new' }).execute(), h.mode)
    const count = 'SELECT count(*)::int AS n FROM doc'
    const isolationLevel = 'repeatable read'
    const viaClient = await withTenantClient(
      h.pool,
      orgA,
      async (c) => {
        const before = (await c.query(count)).rows[0].n
        await add()
        return [before, (await c.query(count)).rows[0].n]
      },
      h.mode,
      { isolationLevel },
    )
    expect(viaClient).toEqual([1, 1])
    const level = await withTenant(
      h.db,
      orgA,
      async (trx) => (await sql<{ level: string }>`SELECT current_setting('transaction_isolation') AS level`.execute(trx)).rows[0]?.level,
      h.mode,
      { isolationLevel },
    )
    expect(level).toBe(isolationLevel)
    const bad = { isolationLevel: 'serializable; DROP TABLE doc' as 'serializable' }
    await expect(withTenantClient(h.pool, orgA, async () => 1, h.mode, bad)).rejects.toThrow(TypeError)
  })

  it('withAllOrgs changes rows of every org inside a migration and restores the role', async () => {
    const h = await withDocs(await create(server.url))
    const trim = sql`UPDATE public.doc SET body = trim(body)`
    await h.db.transaction().execute(async (trx) => {
      const before = (await sql.raw(state).execute(trx)).rows
      if (name === 'single') {
        // 감싸지 않으면 조용히 0행이다. 이 함수가 있는 까닭이다.
        expect((await trim.execute(trx)).numAffectedRows).toBe(0n)
      }
      expect((await withAllOrgs(trx, (t) => trim.execute(t))).numAffectedRows).toBe(2n)
      expect((await sql.raw(state).execute(trx)).rows).toEqual(before)

      await expect(withAllOrgs(trx, () => Promise.reject(new Error('caught')))).rejects.toThrow('caught')
      expect((await sql.raw(state).execute(trx)).rows).toEqual(before)
      await sql`ALTER TABLE public.doc ADD COLUMN note text`.execute(trx)
    })
    await expect(withAllOrgs(h.db, async () => 1)).rejects.toThrow('열린 트랜잭션')
  })

  it('the plain SQL in ADR-0005 does the same', async () => {
    const adr = await readFile(new URL('../../../docs/adr/0005-db-migrations.md', import.meta.url), 'utf8')
    const block = /```sql\n(DO [\s\S]*?)```/.exec(adr)![1]!.replace('public.note', 'public.doc')
    const h = await withDocs(await create(server.url, 1))
    const client = await h.pool.connect()
    await client.query('BEGIN')
    const before = (await client.query(state)).rows
    await client.query(block)
    expect((await client.query(state)).rows).toEqual(before)
    await client.query('COMMIT')
    client.release()
    const bodies = await withSystemClient(h.pool, async (c) => (await c.query('SELECT body FROM doc')).rows, h.mode)
    expect(bodies).toEqual([{ body: 'x' }, { body: 'x' }])
  })
})

it('rejects bad arguments before borrowing a connection', async () => {
  const h = await withDocs(await rolesDatabase(server.url))
  await expect(withTenantClient(h.pool, 'x', async () => 1, h.mode)).rejects.toThrow(TypeError)
  await expect(withTenantClient(h.pool, orgA, async () => 1, 'other' as never)).rejects.toThrow(TypeError)
  // 슈퍼유저 로그인에 single을 넘기면 정책이 무시된다.
  await expect(withTenantClient(h.pool, orgA, async () => 1, 'single')).rejects.toThrow('RLS를 우회하는 역할')
})

it('does not return a connection whose COMMIT failed to the pool', async () => {
  const h = await withDocs(await rolesDatabase(server.url, 1))
  const pids: number[] = []
  const lost = withTenantClient(
    h.pool,
    orgA,
    async (c) => {
      const pid = (await c.query('SELECT pg_backend_pid() AS pid')).rows[0].pid as number
      pids.push(pid)
      await asAdmin(server.url, (admin) => admin.query('SELECT pg_terminate_backend($1)', [pid]))
    },
    h.mode,
  )
  await expect(lost).rejects.toThrow()
  expect(h.pool.totalCount).toBe(0)
  const next = (await h.pool.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
  expect(pids).not.toContain(next)
})
