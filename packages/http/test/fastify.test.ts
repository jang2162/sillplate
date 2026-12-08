import Fastify, { type FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { problems } from '../src/index.ts'
import { registerCore } from '../src/fastify.ts'
import { cases, readinessState } from './adapter-cases.ts'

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
}

describe('fastify adapter', () => {
  let app: FastifyInstance

  beforeAll(async () => {
    app = Fastify()
    await registerCore(app, coreOptions)
    app.get('/svc/zod', async () => z.object({ a: z.string() }).parse({}))
    app.get('/svc/boom', async () => {
      throw new Error('db password=x')
    })
    app.get('/svc/conflict', async () => {
      throw problems.conflict()
    })
    app.post('/svc/echo', async (req) => req.body)
    await app.ready()
  })
  afterAll(() => app.close())

  it.each(cases)('$name', async (c) => {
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
    const other = Fastify()
    await registerCore(other, coreOptions)
    expect(() => other.get('/health/x', async () => 'x')).toThrow('예약 경로와 겹칩니다: /health/x')
    expect(() => other.post('/api/v1/orgs/:id/things', async () => 'x')).toThrow('예약 경로와 겹칩니다')
    await other.close()
  })
})
