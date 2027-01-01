import Fastify, { type FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { problems } from '../src/index.ts'
import { fastifyRequestIdOptions, registerCore } from '../src/fastify.ts'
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

describe('fastify adapter', () => {
  let app: FastifyInstance

  beforeAll(async () => {
    app = Fastify({ ...fastifyRequestIdOptions })
    await registerCore(app, coreOptions)
    app.get('/svc/zod', async () => z.object({ a: z.string() }).parse({}))
    app.get('/svc/boom', async () => {
      throw new Error('db password=x')
    })
    app.get('/svc/conflict', async () => {
      throw problems.conflict()
    })
    app.get('/svc/fake-status', async () => {
      throw Object.assign(new Error('x'), { status: 404 })
    })
    for (const [path, handler] of Object.entries(throwingRoutes)) app.get(path, async () => handler())
    app.post(
      '/svc/schema',
      { schema: { body: { type: 'object', required: ['name'], properties: { name: { type: 'string' } } } } },
      async (req) => req.body,
    )
    app.post('/svc/echo', async (req) => req.body)
    await app.ready()
  })
  afterAll(() => app.close())

  it.each(cases.filter((c) => c.only !== 'hono'))('$name', async (c) => {
    readinessState.fail = c.failReady ?? false
    const res = await app.inject({
      method: c.request.method as 'GET',
      url: c.request.path,
      headers: c.request.headers,
      payload: c.request.body,
    })
    expect(res.statusCode).toBe(c.expected.status)
    expect(String(res.headers['content-type'])).toMatch(c.expected.contentType)
    c.expected.check?.({ status: res.statusCode, headers: res.headers as Record<string, string>, body: res.body }, JSON.parse(res.body))
  })

  it('rejects a service route that conflicts with a reserved path at registration', async () => {
    const other = Fastify({ ...fastifyRequestIdOptions })
    await registerCore(other, coreOptions)
    expect(() => other.get('/health/x', async () => 'x')).toThrow('예약 경로와 겹칩니다: /health/x')
    expect(() => other.post('/api/v1/orgs/:id/members', async () => 'x')).toThrow('예약 경로와 겹칩니다')
    await other.close()
  })

  it('rejects service routes on core org resources whatever the slug segment is', async () => {
    const other = Fastify({ ...fastifyRequestIdOptions })
    await registerCore(other, coreOptions)
    for (const url of [
      '/api/v1/orgs',
      '/api/v1/orgs/:orgSlug',
      '/api/v1/orgs/:slug/members/:memberId',
      '/api/v1/orgs/acme/members',
      '/api/v1/orgs/:orgSlug/billing/summary',
      '/api/v1/orgs/:orgSlug/:resource',
      '/api/v1/orgs/:orgSlug/*',
    ]) {
      expect(() => other.get(url, async () => 'x'), url).toThrow(`예약 경로와 겹칩니다: ${url}`)
    }
    await other.close()
  })

  it('rejects core org resources spelled to slip past caseSensitive: false and ignoreDuplicateSlashes: true', async () => {
    const loose = Fastify({ ...fastifyRequestIdOptions, routerOptions: { caseSensitive: false, ignoreDuplicateSlashes: true } })
    await registerCore(loose, coreOptions)
    // 이 옵션에서는 아래 패턴이 /api/v1/orgs/acme/members 요청을 받으므로 등록 때 막아야 한다.
    for (const url of ['/api/v1/orgs/:s/Members', '/API/v1/orgs/:s/members', '/api/v1//orgs/:s/members', '/api/v1/orgs/:s//members']) {
      expect(() => loose.get(url, async () => 'x'), url).toThrow(`예약 경로와 겹칩니다: ${url}`)
    }
    await loose.close()
  })

  it('accepts service org resources and routes them', async () => {
    const other = Fastify({ ...fastifyRequestIdOptions })
    await registerCore(other, coreOptions)
    other.get('/api/v1/orgs/:orgSlug/notes', async (req) => ({ org: (req.params as { orgSlug: string }).orgSlug }))
    other.get('/api/v1/orgs/:orgSlug/notes/:noteId', async () => 'x')
    other.get('/api/v1/orgs/acme/notes-archive', async () => 'x')
    other.get('/api/v1/orgs/:orgSlug/notes/files/*', async () => 'x')
    const res = await other.inject({ method: 'GET', url: '/api/v1/orgs/acme/notes' })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ org: 'acme' })
    await other.close()
  })

  it('checks the full url of routes registered under a plugin prefix', async () => {
    const other = Fastify({ ...fastifyRequestIdOptions })
    await registerCore(other, coreOptions)
    await other.register(
      async (scoped) => {
        scoped.get('/notes', async () => 'x')
      },
      { prefix: '/api/v1/orgs/:orgSlug' },
    )
    await expect(
      other.register(
        async (scoped) => {
          scoped.get('/members', async () => 'x')
        },
        { prefix: '/api/v1/orgs/:orgSlug' },
      ),
    ).rejects.toThrow('예약 경로와 겹칩니다: /api/v1/orgs/:orgSlug/members')
    await other.close()
  })

  it('logs reqId equal to the incoming X-Request-Id and the response header', async () => {
    const lines: string[] = []
    const logged = Fastify({ ...fastifyRequestIdOptions, logger: { level: 'info', stream: { write: (l: string) => void lines.push(l) } } })
    await registerCore(logged, coreOptions)
    const res = await logged.inject({ method: 'GET', url: '/health', headers: { 'x-request-id': 'trace-42' } })
    expect(res.headers['x-request-id']).toBe('trace-42')
    const entries = lines.map((l) => JSON.parse(l) as { reqId?: string })
    expect(entries.some((e) => e.reqId === 'trace-42')).toBe(true)
    expect(entries.filter((e) => e.reqId !== undefined).every((e) => e.reqId === 'trace-42')).toBe(true)
    await logged.close()
  })

  it('does not reflect an invalid incoming id through genReqId', async () => {
    const other = Fastify({ ...fastifyRequestIdOptions })
    await registerCore(other, coreOptions)
    const res = await other.inject({ method: 'GET', url: '/health', headers: { 'x-request-id': 'bad id' } })
    expect(res.headers['x-request-id']).not.toBe('bad id')
    await other.close()
  })

  it('without fastifyRequestIdOptions it still resolves the id and warns once', async () => {
    const lines: string[] = []
    const bare = Fastify({ logger: { level: 'info', stream: { write: (l: string) => void lines.push(l) } } })
    await registerCore(bare, coreOptions)
    const res = await bare.inject({ method: 'GET', url: '/health', headers: { 'x-request-id': 'abc' } })
    expect(res.headers['x-request-id']).toBe('abc')
    await bare.inject({ method: 'GET', url: '/health' })
    expect(lines.filter((l) => l.includes('fastifyRequestIdOptions'))).toHaveLength(1)
    await bare.close()
  })

  it('does not warn on a correctly configured app when the client sends a valid req- id', async () => {
    const lines: string[] = []
    const logged = Fastify({ ...fastifyRequestIdOptions, logger: { level: 'info', stream: { write: (l: string) => void lines.push(l) } } })
    await registerCore(logged, coreOptions)
    const res = await logged.inject({ method: 'GET', url: '/health', headers: { 'x-request-id': 'req-abc123' } })
    expect(res.headers['x-request-id']).toBe('req-abc123')
    expect(lines.filter((l) => l.includes('fastifyRequestIdOptions'))).toHaveLength(0)
    await logged.close()
  })

  const uuidV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/

  it('requestIdHeader app: an invalid incoming id is replaced by a generated UUIDv7 in header and body', async () => {
    const raw = Fastify({ requestIdHeader: 'x-request-id' })
    await registerCore(raw, coreOptions)
    for (const bad of ['bad id', 'a'.repeat(300)]) {
      const res = await raw.inject({ method: 'GET', url: '/nope', headers: { 'x-request-id': bad } })
      const header = String(res.headers['x-request-id'])
      expect(header).toMatch(uuidV7)
      expect(res.json().requestId).toBe(header)
    }
    await raw.close()
  })

  it('app without options: ids stay UUIDv7 past the base-36 counter rollover', async () => {
    const bare = Fastify()
    await registerCore(bare, coreOptions)
    for (let i = 0; i < 40; i++) {
      const res = await bare.inject({ method: 'GET', url: '/health' })
      expect(String(res.headers['x-request-id'])).toMatch(uuidV7)
    }
    await bare.close()
  })
})

it('GET /api/config awaits an async publicConfig and maps its failure', async () => {
  let fail = false
  const app = Fastify({ ...fastifyRequestIdOptions })
  await registerCore(app, {
    publicConfig: async () => {
      if (fail) throw new Error('timeout exceeded when trying to connect')
      return { ready: true }
    },
    readiness: [],
    mapError,
  })
  expect((await app.inject('/api/config')).json()).toEqual({ ready: true })
  fail = true
  expect((await app.inject('/api/config')).statusCode).toBe(503)
  await app.close()
})
