import Fastify from 'fastify'
import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import { fastifyRequestIdOptions, registerCore } from '../src/fastify.ts'
import { checkRoutes, mountCore } from '../src/hono.ts'
import { HttpProblem, problems, toProblemBody } from '../src/index.ts'

const core = { publicConfig: () => ({}), readiness: [] }

describe('apps that serve their own UI', () => {
  it('fastify: notFoundHandler: false leaves the slot to the service', async () => {
    const app = Fastify({ ...fastifyRequestIdOptions })
    await registerCore(app, { ...core, notFoundHandler: false })
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) throw problems.notFound()
      return reply.type('text/html').send('<html>')
    })
    const page = await app.inject('/projects/1')
    expect([page.statusCode, page.body]).toEqual([200, '<html>'])
    const api = await app.inject('/api/nope')
    expect(api.statusCode).toBe(404)
    expect(api.headers['content-type']).toMatch(/^application\/problem\+json/)
    expect(api.json()).toMatchObject({ code: 'not_found', requestId: api.headers['x-request-id'] })
    await app.close()
  })

  it('fastify: a second handler still fails by default', async () => {
    const app = Fastify({ ...fastifyRequestIdOptions })
    await registerCore(app, core)
    expect(() => app.setNotFoundHandler(() => undefined)).toThrow(/already set/i)
    await app.close()
  })

  it('hono: a later notFound wins and can throw a problem', async () => {
    const app = new Hono()
    mountCore(app, core)
    app.notFound((c) => {
      if (c.req.path.startsWith('/api/')) throw problems.notFound()
      return c.html('<html>')
    })
    expect(await (await app.request('/projects/1')).text()).toBe('<html>')
    const api = await app.request('/api/nope')
    expect(api.status).toBe(404)
    expect(await api.json()).toMatchObject({ code: 'not_found', requestId: api.headers.get('x-request-id') })
  })
})

describe('allowReserved', () => {
  const allowReserved = ['/api/auth/*', '/api/v1/me']

  it('fastify: only listed reserved routes are accepted', async () => {
    const app = Fastify({ ...fastifyRequestIdOptions })
    await registerCore(app, { ...core, allowReserved })
    app.get('/api/auth', async () => 'x')
    app.post('/api/auth/login', async () => 'ok')
    app.get('/api/v1/me', async () => 'x')
    for (const path of ['/api/v1/me/sessions', '/api/v1/admin', '/scim/v2/x', '/health/x']) {
      expect(() => app.get(path, async () => 'x'), path).toThrow('예약 경로와 겹칩니다')
    }
    expect((await app.inject({ method: 'POST', url: '/api/auth/login' })).body).toBe('ok')
    await app.close()
  })

  it('hono: sub-apps and middleware under the listed path are accepted', () => {
    const app = new Hono()
    mountCore(app, core)
    const auth = new Hono()
    auth.use(async (_c, next) => next())
    auth.post('/login', (c) => c.text('ok'))
    app.route('/api/auth', auth)
    expect(() => checkRoutes(app)).toThrow('예약 경로와 겹칩니다')
    expect(() => checkRoutes(app, { allowReserved })).not.toThrow()
    app.get('/api/v1/orgs/:orgSlug/members', (c) => c.text('x'))
    expect(() => checkRoutes(app, { allowReserved })).toThrow('/members')
  })

  it.each([
    ['/api/notes/*', '예외로 둘 필요가 없습니다'],
    ['/api/*', '예외로 둘 필요가 없습니다'],
    ['/api/config', 'core가 답하는 경로'],
    ['/health/*', 'core가 답하는 경로'],
    ['/api/v1/orgs/:orgSlug/*', '조직 경로는 전체를'],
  ])('refuses the entry %s', (entry, message) => {
    expect(() => checkRoutes(new Hono(), { allowReserved: [entry] })).toThrow(message)
  })
})

describe('problem extras', () => {
  const body = (err: unknown) => toProblemBody(err, { requestId: 'r' }).body

  it('carries reason, params and userMessage', () => {
    const extra = { reason: 'note_not_found', params: { path: 'a.md' }, userMessage: '노트가 없습니다.' }
    expect(body(problems.notFound(extra))).toMatchObject({ status: 404, code: 'not_found', title: 'Not found', ...extra })
    expect(body(problems.conflict({ detail: 'Changed.', extensions: { currentHash: 'h' } }))).toMatchObject({
      detail: 'Changed.',
      currentHash: 'h',
    })
  })

  it('still takes a plain detail string and omits absent fields', () => {
    expect(body(problems.conflict('Taken.'))).toEqual({
      type: 'about:blank',
      title: 'Conflict',
      status: 409,
      code: 'conflict',
      detail: 'Taken.',
      requestId: 'r',
    })
  })

  it('extensions cannot replace reason', () => {
    const err = new HttpProblem({
      status: 409,
      code: 'conflict',
      title: 'Conflict',
      reason: 'real',
      extensions: { reason: 'fake', code: 'x' },
    })
    expect(body(err)).toMatchObject({ reason: 'real', code: 'conflict' })
  })
})
