import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { validator } from 'hono/validator'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { problems } from '../src/index.ts'
import { checkRoutes, coreHandler, mountCore } from '../src/hono.ts'
import { cases, mapError, readinessState, throwingRoutes } from './adapter-cases.ts'

const coreOptions = {
  publicConfig: () => ({ appName: 'demo' }),
  readiness: [
    {
      name: 'db',
      check: async () => {
        if (readinessState.fail) throw new Error('password=x')
      },
    },
  ],
  typeBaseUrl: 'https://docs.example.test/errors',
  mapError,
}

const safeJson = (t: string): Record<string, any> => {
  try {
    return JSON.parse(t)
  } catch {
    return {}
  }
}

function build(): Hono {
  const app = new Hono()
  mountCore(app, coreOptions)
  app.get('/svc/zod', () => z.object({ a: z.string() }).parse({}) as never)
  app.get('/svc/boom', () => {
    throw new Error('db password=x')
  })
  app.get('/svc/conflict', () => {
    throw problems.conflict()
  })
  app.get('/svc/fake-status', () => {
    throw Object.assign(new Error('x'), { status: 404 })
  })
  app.get('/svc/fake-status-code', () => {
    throw Object.assign(new Error('x'), { statusCode: 404 })
  })
  app.get('/svc/http-exception-401', () => {
    throw new HTTPException(401, { message: 'nope' })
  })
  app.get('/svc/http-exception-418', () => {
    throw new HTTPException(418)
  })
  app.get('/svc/http-exception-503', () => {
    throw new HTTPException(503)
  })
  app.get('/svc/http-exception-502', () => {
    throw new HTTPException(502)
  })
  for (const [path, handler] of Object.entries(throwingRoutes)) app.get(path, handler)
  app.get('/raw', () => new Response('x'))
  // Hono는 c.req.json()의 파싱 실패를 SyntaxError로 던지고, validator('json')만 HTTPException(400)으로 바꾼다.
  app.post(
    '/svc/echo',
    validator('json', (v) => v),
    (c) => c.json(c.req.valid('json')),
  )
  app.post('/svc/raw-json', async (c) => c.json(await c.req.json()))
  return app
}

describe('mountCore logger option', () => {
  it('sends the 500 error and requestId to the injected logger instead of console.error', async () => {
    const calls: Array<{ obj: Record<string, unknown>; msg?: string }> = []
    const app = new Hono()
    mountCore(app, { ...coreOptions, logger: { error: (obj, msg) => void calls.push({ obj: obj as Record<string, unknown>, msg }) } })
    app.get('/svc/boom', () => {
      throw new Error('db password=x')
    })
    const res = await app.request('/svc/boom', { headers: { 'x-request-id': 'rid-7' } })
    expect(res.status).toBe(500)
    expect(calls).toHaveLength(1)
    expect(calls[0]!.obj.requestId).toBe('rid-7')
    expect(calls[0]!.obj.err).toBeInstanceOf(Error)
  })
})

describe('hono adapter', () => {
  const app = build()
  checkRoutes(app)

  it.each(cases.filter((c) => c.only !== 'fastify'))('$name', async (c) => {
    readinessState.fail = c.failReady ?? false
    const res = await app.request(c.request.path, { method: c.request.method, headers: c.request.headers, body: c.request.body })
    const body = await res.text()
    expect(res.status).toBe(c.expected.status)
    expect(res.headers.get('content-type') ?? '').toMatch(c.expected.contentType)
    c.expected.check?.({ status: res.status, headers: Object.fromEntries(res.headers.entries()), body }, safeJson(body))
  })

  it('raw c.req.json() SyntaxError stays a 500 that does not leak the parser message', async () => {
    const res = await app.request('/svc/raw-json', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"a":' })
    const body = await res.text()
    expect(res.status).toBe(500)
    expect(res.headers.get('content-type')).toMatch(/^application\/problem\+json/)
    expect(body).not.toContain('JSON')
  })

  it('checkRoutes rejects a service route under a reserved path', () => {
    const other = new Hono()
    mountCore(other, coreOptions)
    other.get('/api/config/x', (c) => c.text('x'))
    expect(() => checkRoutes(other)).toThrow('예약 경로와 겹칩니다: /api/config/x')
  })

  it.each([
    '/api/v1/orgs',
    '/api/v1/orgs/:orgSlug',
    '/api/v1/orgs/:slug/members/:memberId',
    '/api/v1/orgs/acme/members',
    '/api/v1/orgs/:orgSlug/webhooks',
    '/api/v1/orgs/:orgSlug/:resource',
    '/api/v1/orgs/:orgSlug/*',
    // Hono 정규식은 /와도 맞아 /api/v1/orgs/acme/data/export 요청을 받는다.
    '/api/v1/orgs/:s{.+}/export',
  ])('checkRoutes rejects a service route on core org path %s', (path) => {
    const other = new Hono()
    mountCore(other, coreOptions)
    other.get(path, (c) => c.text('x'))
    expect(() => checkRoutes(other)).toThrow(`예약 경로와 겹칩니다: ${path}`)
  })

  it('checkRoutes rejects a core org resource mounted through a sub-app', () => {
    const other = new Hono()
    mountCore(other, coreOptions)
    const org = new Hono()
    org.get('/notes', (c) => c.text('x'))
    org.get('/members', (c) => c.text('x'))
    other.route('/api/v1/orgs/:orgSlug', org)
    expect(() => checkRoutes(other)).toThrow('예약 경로와 겹칩니다: /api/v1/orgs/:orgSlug/members')
  })

  it('checkRoutes accepts service org resources, and they route', async () => {
    const other = new Hono()
    mountCore(other, coreOptions)
    const org = new Hono()
    org.get('/notes', (c) => c.json({ org: c.req.param('orgSlug') }))
    org.get('/notes/:noteId', (c) => c.text('x'))
    other.route('/api/v1/orgs/:orgSlug', org)
    other.use('/api/v1/orgs/:orgSlug/notes/*', async (_c, next) => next())
    other.get('/api/v1/orgs/acme/notes-archive', (c) => c.text('x'))
    expect(() => checkRoutes(other)).not.toThrow()
    const res = await other.request('/api/v1/orgs/acme/notes')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ org: 'acme' })
  })

  it('checkRoutes accepts the core routes and ordinary service routes', () => {
    const other = new Hono()
    mountCore(other, coreOptions)
    other.get('/svc/ok', (c) => c.text('x'))
    expect(() => checkRoutes(other)).not.toThrow()
  })
})

it('lets another core package register a reserved path through coreHandler', () => {
  const app = new Hono()
  mountCore(app, coreOptions)
  app.post(
    '/api/auth/sign-in',
    coreHandler((c) => c.text('ok')),
  )
  expect(() => checkRoutes(app)).not.toThrow()
  app.post('/api/auth/other', (c) => c.text('no'))
  expect(() => checkRoutes(app)).toThrow('/api/auth/other')
})
