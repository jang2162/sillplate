import type { AddressInfo } from 'node:net'
import { serve } from '@hono/node-server'
import { problems } from '@sillplate/http'
import { fastifyRequestIdOptions, registerCore } from '@sillplate/http/fastify'
import { checkRoutes, mountCore } from '@sillplate/http/hono'
import { startPostgres } from '@sillplate/testing'
import Fastify from 'fastify'
import { Hono } from 'hono'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { Auth } from '../src/auth.ts'
import * as fastify from '../src/fastify.ts'
import * as hono from '../src/hono.ts'
import { authenticatorClock, jar, PASSWORD, rolesDatabase, SECOND_FACTOR, SETUP, startAuth } from './helpers.ts'

let server: Awaited<ReturnType<typeof startPostgres>>
let cleanup: (() => Promise<unknown>)[] = []
beforeAll(async () => {
  server = await startPostgres()
}, 180_000)
afterEach(async () => {
  for (const close of cleanup.reverse()) await close()
  cleanup = []
})
afterAll(async () => {
  await server?.stop()
})

const pages = (path: string) => !path.startsWith('/s/')
const coreOptions = (auth: Auth) => ({ publicConfig: async () => ({ publicUrl: 'x', ...(await auth.publicConfig()) }), readiness: [] })

const frameworks: Record<string, (auth: Auth) => Promise<string>> = {
  async fastify(auth) {
    const app = Fastify({ ...fastifyRequestIdOptions, routerOptions: { caseSensitive: false, ignoreDuplicateSlashes: true } })
    await registerCore(app, { ...coreOptions(auth), notFoundHandler: false })
    await fastify.registerAuth(app, auth, { pages })
    app.all('/api/v1/notes', async (request, reply) => {
      const session = await fastify.sessionOf(auth, request, reply)
      if (!session) throw problems.unauthenticated()
      return { by: session.user.username }
    })
    app.get('/api/v1/open', async () => 'open')
    app.get('/s/:id', async () => 'shared')
    app.setNotFoundHandler((_request, reply) => reply.type('text/html').send('<page>'))
    cleanup.push(() => app.close())
    return app.listen({ host: '127.0.0.1', port: 0 })
  },
  // 전역 Request를 바꾸지 않는 서비스도 있다. 한 번 바꾸면 이 프로세스에서는 돌아오지 않으므로 앞에 둔다.
  'hono with the global Request left alone': honoApp({ overrideGlobalObjects: false }),
  hono: honoApp({ overrideGlobalObjects: true }),
}

function honoApp(options: { overrideGlobalObjects: boolean }) {
  return async (auth: Auth) => {
    const app = new Hono()
    mountCore(app, coreOptions(auth))
    hono.mountAuth(app, auth, { pages })
    app.all('/api/v1/notes', async (c) => {
      const session = await hono.sessionOf(auth, c)
      if (!session) throw problems.unauthenticated()
      return c.json({ by: session.user.username })
    })
    app.get('/api/v1/open', (c) => c.text('open'))
    app.get('/s/:id', (c) => c.text('shared'))
    app.notFound((c) => c.html('<page>'))
    checkRoutes(app)
    const node = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1', ...options })
    cleanup.push(() => new Promise((resolve) => node.close(resolve)))
    await new Promise((resolve) => node.once('listening', resolve))
    return `http://127.0.0.1:${(node.address() as AddressInfo).port}`
  }
}

describe.each(Object.keys(frameworks))('%s', (name) => {
  const start = async (
    config: Parameters<typeof startAuth>[2] = { PUBLIC_URL: 'http://127.0.0.1' },
    extra: Parameters<typeof startAuth>[1] = {},
  ) => {
    const db = await rolesDatabase(server.url)
    cleanup.push(() => db.close())
    const started = await startAuth(db, extra, config)
    const base = await frameworks[name]!(started.auth)
    const call = (path: string, init: RequestInit & { json?: unknown } = {}) => {
      const { json, headers, ...rest } = init
      const body = json === undefined ? {} : { method: 'POST', body: JSON.stringify(json) }
      return fetch(base + path, {
        ...body,
        ...rest,
        headers: { ...(json === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
      })
    }
    return { ...started, db, base, call }
  }

  it('walks from the log key to a signed-in request and back out', async () => {
    const { call, key, db, base } = await start()
    expect((await (await call('/api/config')).json()).auth.setup.required).toBe(true)
    for (const path of ['/api/v1/open', '/API/v1/open', '/%61pi/v1/open', '/s/note', '/S/note', '/api/v1/notes']) {
      const res = await call(path)
      expect(res.status, path).toBe(401)
      expect(res.headers.get('content-type'), path).toContain('application/problem+json')
    }
    expect(await (await call('/setup')).text()).toBe('<page>')
    expect((await call('/health')).status).toBe(200)

    const done = await call('/api/auth/setup', { json: { key: key(), ...SETUP }, headers: { 'user-agent': 'Browser' } })
    expect([done.status, done.headers.get('cache-control')]).toEqual([200, 'no-store'])
    const cookie = jar(done.headers.getSetCookie())
    expect(done.headers.getSetCookie()).toHaveLength(2)
    expect((await (await call('/api/config')).json()).auth.setup).toEqual({ required: false })
    expect(await (await call('/api/v1/open')).text()).toBe('open')
    expect(await (await call('/s/note')).text()).toBe('shared')

    expect(await (await call('/api/v1/notes', { headers: { cookie } })).json()).toEqual({ by: 'owner.one' })
    expect((await call('/api/v1/notes', { method: 'POST', headers: { cookie, origin: base } })).status).toBe(200)
    const foreign = await call('/api/v1/notes', { method: 'POST', headers: { cookie, origin: 'https://evil.example' } })
    expect([foreign.status, (await foreign.json()).reason]).toEqual([403, 'cross_origin'])
    expect((await db.pool.query('SELECT ip_address, user_agent FROM core.session')).rows).toEqual([
      { ip_address: '127.0.0.1', user_agent: 'Browser' },
    ])

    // 기간을 늘린 쿠키는 서비스의 응답에도 실린다.
    await db.pool.query("UPDATE core.session SET expires_at = now() + interval '20 days'")
    expect((await call('/api/v1/notes', { headers: { cookie } })).headers.getSetCookie().join()).toContain('session_token=')

    const out = await call('/api/auth/sign-out', { method: 'POST', headers: { cookie } })
    expect([out.status, await out.text()]).toEqual([204, ''])
    expect((await call('/api/v1/notes', { headers: { cookie } })).status).toBe(401)
  })

  it('keeps the routes of the service closed until the second factor is there', async () => {
    const clock = authenticatorClock()
    const { call, key } = await start(undefined, { secondFactor: SECOND_FACTOR })
    const json = { key: key(), ...SETUP, signInPolicy: 'password_and_second_factor' }
    const step = await call('/api/auth/setup', { json })
    expect([step.status, (await step.json()).status]).toEqual([200, 'second_factor_setup_required'])
    const cookie = jar(step.headers.getSetCookie())
    expect((await call('/api/v1/notes', { headers: { cookie } })).status).toBe(401)
    const app = await (await call('/api/auth/totp/setup', { method: 'POST', headers: { cookie } })).json()
    const done = await call('/api/auth/totp', { json: { state: app.state, code: clock.next(app.secret) }, headers: { cookie } })
    expect(done.status).toBe(200)
    expect((await call('/api/v1/notes', { headers: { cookie } })).status).toBe(401)
    expect((await call('/api/v1/notes', { headers: { cookie: jar(done.headers.getSetCookie()) } })).status).toBe(200)
  })

  it('answers broken bodies, unknown paths and limits in the shared error format', async () => {
    const { call } = await start()
    const post = (body: string, type = 'application/json') =>
      call('/api/auth/setup/check', { method: 'POST', body, headers: { 'content-type': type } })
    for (const body of ['{', '[]', 'null', '{"key":1}']) {
      const res = await post(body)
      expect([res.status, (await res.json()).code], body).toEqual([400, 'validation_failed'])
    }
    expect((await post('x'.repeat(70_000))).status).toBe(413)
    for (let i = 0; i < 100; i++) await post('{"key":"00000-00000-00000-00000"}')
    const limited = await post('{"key":"00000-00000-00000-00000"}')
    expect([limited.status, (await limited.json()).reason]).toEqual([429, 'too_many_attempts'])
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0)
  })

  it('reads a body that comes without a length, and stops at the limit', async () => {
    const { call } = await start()
    const chunked = (...chunks: string[]) =>
      call('/api/auth/setup/check', {
        method: 'POST',
        body: new Blob(chunks).stream(),
        headers: { 'content-type': 'application/json' },
        duplex: 'half',
      } as RequestInit)
    const wrong = await chunked('{"key":"00000-', '00000-00000-00000"}')
    expect([wrong.status, (await wrong.json()).reason]).toEqual([401, 'setup_key_invalid'])
    const large = await chunked(...Array<string>(70).fill('x'.repeat(1000)))
    expect([large.status, (await large.json()).code]).toEqual([413, 'bad_request'])
  })

  it('reads the peer and its X-Forwarded headers', async () => {
    const { call, key, warnings, db } = await start({ PUBLIC_URL: 'https://stamp.example.com', TRUST_PROXY: '127.0.0.1' })
    const json = { key: key(), ...SETUP, password: PASSWORD }
    const refused = await call('/api/auth/setup', { json, headers: { 'x-forwarded-proto': 'http' } })
    expect([refused.status, (await refused.json()).reason]).toEqual([403, 'https_required'])
    const done = await call('/api/auth/setup', { json, headers: { 'x-forwarded-proto': 'https', 'x-forwarded-for': '203.0.113.9' } })
    expect(done.status).toBe(200)
    expect(done.headers.getSetCookie().every((c) => c.startsWith('__Secure-'))).toBe(true)
    expect((await db.pool.query('SELECT ip_address FROM core.session')).rows).toEqual([{ ip_address: '203.0.113.9' }])
    expect(warnings).toEqual([])
  })

  it('warns once when a proxy is not in TRUST_PROXY', async () => {
    const { call, warnings } = await start()
    for (let i = 0; i < 3; i++) await call('/setup', { headers: { 'x-forwarded-for': '203.0.113.9' } })
    expect(warnings).toEqual([expect.stringContaining('127.0.0.1')])
  })
})
