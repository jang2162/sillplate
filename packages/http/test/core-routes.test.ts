import { describe, expect, it } from 'vitest'
import {
  assertNoReservedConflict,
  createCoreHandlers,
  isReservedPath,
  ORG_RESOURCES_PREFIX,
  RESERVED_ORG_RESOURCES,
  RESERVED_PATHS,
} from '../src/index.ts'

const never = () => new Promise<void>(() => {})

describe('core handlers', () => {
  it('health ok', () => {
    const h = createCoreHandlers({ publicConfig: () => ({}), readiness: [] })
    expect(h.health()).toMatchObject({ status: 200, body: { status: 'ok' } })
  })

  it('ready ok', async () => {
    const h = createCoreHandlers({ publicConfig: () => ({}), readiness: [{ name: 'db', check: async () => {} }] })
    const res = await h.ready()
    expect(res.status).toBe(200)
    expect(res.headers['Content-Type']).toBe('application/json')
    expect(res.body).toEqual({ status: 'ready', checks: { db: 'ok' } })
  })

  it('ready reports failed check as 503 without the error message', async () => {
    const h = createCoreHandlers({
      publicConfig: () => ({}),
      readiness: [
        {
          name: 'db',
          check: async () => {
            throw new Error('password=hunter2')
          },
        },
        { name: 'cache', check: async () => {} },
      ],
    })
    const res = await h.ready()
    expect(res.status).toBe(503)
    expect(res.headers['Content-Type']).toBe('application/problem+json')
    expect(res.body).toMatchObject({ status: 503, code: 'unavailable', checks: { db: 'failed', cache: 'ok' } })
    expect(JSON.stringify(res.body)).not.toContain('hunter2')
  })

  it('ready(ctx) puts requestId and typeBaseUrl-based type in the 503 body; without ctx requestId is omitted', async () => {
    const h = createCoreHandlers({
      publicConfig: () => ({}),
      readiness: [
        {
          name: 'db',
          check: async () => {
            throw new Error('x')
          },
        },
      ],
    })
    const withCtx = await h.ready({ requestId: 'rid-1', typeBaseUrl: 'https://docs.example.test/errors' })
    expect(withCtx.body).toMatchObject({
      requestId: 'rid-1',
      type: 'https://docs.example.test/errors/unavailable',
      checks: { db: 'failed' },
    })
    const without = await h.ready()
    expect(without.body).not.toHaveProperty('requestId')
    expect(without.body).toMatchObject({ type: 'about:blank', code: 'unavailable' })
  })

  it('ready times out to 503', async () => {
    const h = createCoreHandlers({ publicConfig: () => ({}), readiness: [{ name: 'x', check: never }], readinessTimeoutMs: 50 })
    const started = Date.now()
    const res = await h.ready()
    expect(Date.now() - started).toBeLessThan(200)
    expect(res.status).toBe(503)
    expect((res.body as { checks: Record<string, string> }).checks.x).toBe('timeout')
  })

  it('config is no-store', async () => {
    const h = createCoreHandlers({ publicConfig: () => ({ appName: 'x' }), readiness: [] })
    const res = await h.config()
    expect(res).toMatchObject({ status: 200, body: { appName: 'x' } })
    expect(res.headers['Cache-Control']).toBe('no-store')
    expect(res.headers['Content-Type']).toBe('application/json')
  })

  it('config waits for values read from the database', async () => {
    const h = createCoreHandlers({ publicConfig: async () => ({ auth: { setup: { required: true } } }), readiness: [] })
    expect((await h.config()).body).toEqual({ auth: { setup: { required: true } } })
  })
})

describe('reserved paths', () => {
  it('reserved conflict throws', () => {
    expect(() => assertNoReservedConflict(['/health/x'], [])).toThrow('예약 경로와 겹칩니다: /health/x')
    expect(() => assertNoReservedConflict(['/api/v1/things'], [])).not.toThrow()
    expect(() => assertNoReservedConflict(['/health'], ['/health'])).not.toThrow()
  })

  it('matches exact or prefix with slash only', () => {
    expect(isReservedPath('/health')).toBe(true)
    expect(isReservedPath('/healthz')).toBe(false)
    expect(isReservedPath('/api/v1/orgs/1')).toBe(true)
  })

  // 조직 경로: 목록·조직 하나·core 이름은 예약, 그 밖의 이름은 서비스 것.
  it.each([
    '/api/v1/orgs',
    '/api/v1/orgs/:orgSlug',
    '/api/v1/orgs/acme',
    '/api/v1/orgs/acme/',
    '/api/v1/orgs/:orgSlug?',
    '/api/v1/orgs/*',
    '/api/v1/orgs/:orgSlug/members',
    '/api/v1/orgs/:slug/members/:memberId',
    '/api/v1/orgs/acme/members',
    '/api/v1/orgs/:orgSlug{[a-z0-9-]+}/billing/summary',
    '/api/v1/orgs/:orgSlug(^[a-z]+$)/audit-events',
    '/api/v1/orgs/:orgSlug/*',
    '/api/v1/orgs/:orgSlug/:resource',
    '/api/v1/orgs/:orgSlug/:resource/:id',
    '/api/v1/orgs/:orgSlug/mem*',
    '/api/v1/orgs/:orgSlug/api-:kind',
    '/api/v1/orgs/*/notes',
    '/api/v1/orgs/:slug{[a-z/]+}/notes',
    '/api/v1/orgs/:orgSlug{[a-z0-9-]+}/notes',
    '/api/v1/orgs/:orgSlug(^[a-z]+$)/notes',
    '/api/v1/orgs/:s{.+}/notes',
    '/api/v1/orgs/:s{.+}/export',
    '/api/v1/orgs/:orgSlug/Members',
    '/API/v1/orgs/:orgSlug/members',
    '/api/v1//orgs/:orgSlug/members',
    '/api/v1/orgs/:orgSlug//members',
    '/Health/x',
  ])('reserves %s', (path) => {
    expect(isReservedPath(path)).toBe(true)
  })

  it.each([
    '/api/v1/orgs/:orgSlug/notes',
    '/api/v1/orgs/:slug/notes/:noteId',
    '/api/v1/orgs/acme/notes',
    '/api/v1/orgs/:orgSlug/notes/*',
    '/api/v1/orgs/:orgSlug/notes-:id',
    '/api/v1/orgs/:orgSlug/membership-cards',
    '/api/v1/orgs/:orgSlug/Notes',
    '/api/v1/orgsx',
    '/api/v1/*',
    '/api/*',
    '/*',
    '*',
  ])('leaves %s to the service', (path) => {
    expect(isReservedPath(path)).toBe(false)
  })

  it('reserves every listed org resource name and nothing at the org root is a service name', () => {
    expect(RESERVED_PATHS).not.toContain(ORG_RESOURCES_PREFIX)
    for (const name of RESERVED_ORG_RESOURCES) {
      expect(isReservedPath(`${ORG_RESOURCES_PREFIX}/:orgSlug/${name}`)).toBe(true)
      expect(isReservedPath(`${ORG_RESOURCES_PREFIX}/:orgSlug/${name}/:id`)).toBe(true)
    }
  })
})
