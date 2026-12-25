import { registerCore } from '@sillplate/http/fastify'
import { checkRoutes, mountCore } from '@sillplate/http/hono'
import { problems } from '@sillplate/http'
import { coreDbSource, createDb, runMigrations } from '@sillplate/db'
import {
  createTestDatabase,
  findUnguardedOrgRoutes,
  findUnprotectedTables,
  recordRoutes,
  routesOf,
  startPostgres,
} from '@sillplate/testing'
import type { OrgRouteCheck, TestRoute } from '@sillplate/testing'
import Fastify from 'fastify'
import { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const core = { publicConfig: () => ({}), readiness: [] }
const ORG = '/api/v1/orgs/:orgSlug'

/** 앱이 조직을 확인하는 자리. 로그인을 먼저, 조직을 다음에 본다. */
function guard(signedIn: boolean, slug: string | undefined): void {
  if (!signedIn) throw problems.unauthenticated()
  if (slug !== 'default') throw problems.notFound()
}

type App = { routes: TestRoute[]; request: OrgRouteCheck['request'] }

/** `broken`이면 확인을 빠뜨린 라우트, 던지는 라우트, 다른 404를 내는 라우트를 더한다. */
async function fastifyApp(broken = false): Promise<App> {
  const app = Fastify()
  const routes = recordRoutes(app)
  await registerCore(app, core)
  const check = async (req: { headers: Record<string, unknown>; params: unknown }) =>
    guard(req.headers.authorization === 'yes', (req.params as { orgSlug?: string }).orgSlug)
  app.get(`${ORG}/notes`, { preHandler: check }, async () => [])
  app.delete(`${ORG}/notes/:noteId(^[0-9a-f-]{36}$)`, { preHandler: check }, async () => 'ok')
  app.get(`${ORG}/files/*`, { preHandler: check }, async () => 'ok')
  app.get('/api/v1/status', async () => 'not an org route')
  if (broken) {
    app.post(`${ORG}/open`, async () => 'leaked')
    app.get(`${ORG}/throws`, async () => {
      throw new Error('org is missing')
    })
    app.get(`${ORG}/other-404`, async (req) => {
      if (req.headers.authorization !== 'yes') throw problems.unauthenticated()
      throw problems.notFound({ detail: 'no such organization' })
    })
  }
  return {
    routes,
    request: async ({ method, path, signedIn }) => {
      const res = await app.inject({ method: method as 'GET', url: path, headers: signedIn ? { authorization: 'yes' } : {} })
      return { status: res.statusCode, body: res.headers['content-type']?.toString().includes('json') ? res.json() : res.body }
    },
  }
}

async function honoApp(broken = false): Promise<App> {
  const app = new Hono()
  mountCore(app, { ...core, logger: { error: () => undefined } })
  const org = new Hono()
  // 조직 전체에 거는 `use('*')`는 core의 조직 리소스까지 덮어 checkRoutes가 거절한다.
  for (const path of ['/notes/*', '/files/*']) {
    org.use(path, async (c, next) => {
      guard(c.req.header('authorization') === 'yes', c.req.param('orgSlug'))
      await next()
    })
  }
  org.get('/notes', (c) => c.json([]))
  org.delete('/notes/:noteId{[0-9a-f-]{36}}', (c) => c.text('ok'))
  org.get('/files/*', (c) => c.text('ok'))
  if (broken) {
    app.post(`${ORG}/open`, (c) => c.text('leaked'))
    app.get(`${ORG}/throws`, () => {
      throw new Error('org is missing')
    })
    app.get(`${ORG}/other-404`, (c) => {
      if (c.req.header('authorization') !== 'yes') throw problems.unauthenticated()
      throw problems.notFound({ detail: 'no such organization' })
    })
  }
  app.route(ORG, org)
  checkRoutes(app)
  return {
    routes: routesOf(app),
    request: async ({ method, path, signedIn }) => {
      const res = await app.request(path, { method, headers: signedIn ? { authorization: 'yes' } : {} })
      const text = await res.text()
      return { status: res.status, body: res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text }
    },
  }
}

describe.each([
  ['fastify', fastifyApp],
  ['hono', honoApp],
])('findUnguardedOrgRoutes with %s', (_name, build) => {
  it('passes an app that checks every route', async () => {
    const app = await build()
    expect(app.routes.filter((r) => r.path.startsWith(ORG) && r.method !== 'HEAD')).toHaveLength(3)
    expect(await findUnguardedOrgRoutes(app)).toEqual([])
  })

  it('finds a route without the check, one that fails and one with its own 404', async () => {
    const found = await findUnguardedOrgRoutes(await build(true))
    expect(found.filter((f) => f.startsWith(`POST ${ORG}/open`))).toHaveLength(3)
    expect(found.filter((f) => f.startsWith(`GET ${ORG}/throws`))).toHaveLength(3)
    expect(found.filter((f) => f.startsWith(`GET ${ORG}/other-404`))).toEqual([expect.stringContaining('본문')])
    expect(found).toHaveLength(7)
  })
})

describe('findUnguardedOrgRoutes', () => {
  const answer = (status: number, body: unknown = {}) => ({ status, body })
  const files = `${ORG}/files`

  it('lets a listed public route answer without a login, but not for another org', async () => {
    const request =
      (leak: boolean): OrgRouteCheck['request'] =>
      async ({ path, signedIn }) =>
        path.includes('/default/') || leak ? answer(200) : signedIn ? answer(404, { code: 'not_found' }) : answer(401)
    const routes = [{ method: 'GET', path: files }]
    expect(await findUnguardedOrgRoutes({ routes, request: request(false), public: [`GET ${files}`] })).toEqual([])
    expect(await findUnguardedOrgRoutes({ routes, request: request(false) })).toHaveLength(1)
    expect(await findUnguardedOrgRoutes({ routes, request: request(true), public: [`GET ${files}`] })).toHaveLength(2)
  })

  it('fills parameters, and uses the given values', async () => {
    const paths = new Set<string>()
    await findUnguardedOrgRoutes({
      routes: ['/:a/x/:b{[0-9]{3}}/*', '/:a?', '/*path'].map((p) => ({ method: 'GET', path: `/api/v1/orgs/:slug${p}` })),
      request: async ({ path, signedIn }) => {
        paths.add(path)
        return signedIn ? answer(404, { code: 'not_found' }) : answer(401)
      },
      fill: { b: '123', path: 'rules/a.md' },
      orgSlug: 'mine',
    })
    const id = '019a0000-0000-7000-8000-000000000000'
    expect([...paths].filter((p) => p.includes('/mine/'))).toEqual([
      `/api/v1/orgs/mine/${id}/x/123/x`,
      `/api/v1/orgs/mine/${id}`,
      '/api/v1/orgs/mine/rules/a.md',
    ])
  })

  it('refuses to pass when nothing was collected or a public entry is stale', async () => {
    const request = async () => answer(401)
    await expect(findUnguardedOrgRoutes({ routes: [{ method: 'GET', path: '/api/v1/me' }], request })).rejects.toThrow('하나도')
    await expect(
      findUnguardedOrgRoutes({ routes: [{ method: 'GET', path: files }], request, public: ['GET /api/v1/orgs/:orgSlug/gone'] }),
    ).rejects.toThrow('/gone')
  })
})

describe('database tools', () => {
  let server: Awaited<ReturnType<typeof startPostgres>>
  beforeAll(async () => {
    server = await startPostgres()
  }, 180_000)
  afterAll(() => server?.stop())

  const open = (url: string) => createDb({ DATABASE_URL: url, DATABASE_POOL_MAX: 2 })

  it('finds every way a table can miss its policy', async () => {
    const h = open(await createTestDatabase(server.url))
    await runMigrations({ pool: h.pool, sources: [coreDbSource] })
    await h.pool.query(`
      CREATE SCHEMA other;
      CREATE TABLE users (id int);
      CREATE TABLE note (org_id uuid);     SELECT core.enable_tenant_rls('note');
      CREATE TABLE members (org_id uuid);
      CREATE TABLE no_rls (org_id uuid);
      CREATE TABLE no_force (org_id uuid);  SELECT core.enable_tenant_rls('no_force');  ALTER TABLE no_force NO FORCE ROW LEVEL SECURITY;
      CREATE TABLE no_policy (org_id uuid); SELECT core.enable_tenant_rls('no_policy'); DROP POLICY tenant_isolation ON no_policy;
      CREATE TABLE other.forgotten (id int);
    `)
    expect(await findUnprotectedTables(h.pool, { withoutOrg: ['users', 'renamed'], exempt: ['members'] })).toEqual([
      'no_force: FORCE 없음',
      'no_policy: tenant_isolation 정책 없음',
      'no_rls: RLS, FORCE, tenant_isolation 정책 없음',
      'other.forgotten: org_id가 없습니다',
      'renamed: 목록에 있지만 테이블이 없습니다',
    ])
    await h.close()
  })

  it('clones a migrated database', async () => {
    const base = await createTestDatabase(server.url)
    const h = open(base)
    await h.pool.query("CREATE TABLE seeded AS SELECT 'row' AS body")
    await h.close()
    const template = new URL(base).pathname.slice(1)
    const urls = await Promise.all([createTestDatabase(server.url, { template }), createTestDatabase(server.url, { template })])
    for (const url of urls) {
      const clone = open(url)
      expect((await clone.pool.query('SELECT body FROM seeded')).rows).toEqual([{ body: 'row' }])
      await clone.pool.query('DELETE FROM seeded')
      await clone.close()
    }
  })
})
