import { Writable } from 'node:stream'
import { createDb, createProbeDb, runMigrations } from '@sillplate/db'
import type { DbHandle } from '@sillplate/db'
import { createLogger } from '@sillplate/telemetry'
import { createTestDatabase, startPostgres } from '@sillplate/testing'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createAppAuth, SOURCES } from '../src/auth.ts'
import { readConfig } from '../src/config.ts'
import { buildServer } from '../src/server.ts'
import { validEnv } from './helpers.ts'

let server: Awaited<ReturnType<typeof startPostgres>>
let db: DbHandle
let probe: DbHandle
let app: FastifyInstance
const logs: Array<Record<string, unknown>> = []

beforeAll(async () => {
  server = await startPostgres()
  const config = readConfig({ ...validEnv(await createTestDatabase(server.url)), LOG_LEVEL: 'info' })
  db = createDb(config)
  await runMigrations({ pool: db.pool, sources: SOURCES })
  const sink = new Writable({
    write(chunk, _enc, cb) {
      logs.push(JSON.parse(String(chunk)) as Record<string, unknown>)
      cb()
    },
  })
  const logger = createLogger({ level: config.LOG_LEVEL, format: 'json', name: 'reference-app' }, sink)
  probe = createProbeDb(config)
  const auth = createAppAuth(config, db.pool, () => undefined)
  await auth.createAdmin({ username: 'boss', password: 'correct horse battery staple' })
  app = await buildServer({ config, auth, probe: probe.pool, logger })
  // 서비스의 라우트가 낼 법한 두 오류.
  app.get('/api/v1/test/duplicate', async () => {
    await db.pool.query(
      "CREATE TEMP TABLE t (email text UNIQUE); INSERT INTO t VALUES ('a@secret.example'); INSERT INTO t VALUES ('a@secret.example')",
    )
  })
  app.get('/api/v1/test/db-down', async () => {
    const down = createDb({ DATABASE_URL: 'postgres://u:p@127.0.0.1:1/x', DATABASE_POOL_MAX: 1 })
    await down.pool.query('SELECT 1').finally(() => down.close())
  })
  await app.ready()
}, 180_000)

afterAll(async () => {
  await app?.close()
  await db?.close()
  await probe?.close()
  await server?.stop()
})

describe('reference-app server', () => {
  it('answers 500 without leaving row values in the Fastify log', async () => {
    expect((await app.inject('/api/v1/test/duplicate')).statusCode).toBe(500)
    const line = logs.find((l) => l.msg === 'unhandled error' && (l.err as { code?: string }).code === '23505')
    expect(line).toMatchObject({ err: { constraint: 't_email_key' } })
    expect(JSON.stringify(logs)).not.toContain('secret.example')
  })

  it('answers 503 when the database cannot be reached', async () => {
    const res = await app.inject('/api/v1/test/db-down')
    expect([res.statusCode, res.headers['retry-after'], res.json().reason]).toEqual([503, '5', 'database_unavailable'])
  })

  it('GET /health is 200', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ status: 'ok' })
  })

  it('GET /api/config exposes only public values', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/config' })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({
      deploymentMode: 'selfhost',
      publicUrl: 'https://ref.example.test',
      greeting: 'hello',
      auth: { setup: { required: false }, methods: ['password'], secondFactors: ['totp', 'passkey'], singleAccount: false },
    })
  })

  it('GET /api/v1/hello greets the person who signed in', async () => {
    expect((await app.inject('/api/v1/hello')).statusCode).toBe(401)
    const signedIn = await app.inject({
      method: 'POST',
      url: '/api/auth/sign-in',
      headers: { origin: 'https://ref.example.test' },
      payload: { login: 'boss', password: 'correct horse battery staple' },
    })
    expect(signedIn.statusCode).toBe(200)
    const cookies = Object.fromEntries(signedIn.cookies.map((c) => [c.name, c.value]))
    const res = await app.inject({ method: 'GET', url: '/api/v1/hello', cookies })
    expect(res.json()).toEqual({ message: 'hello, boss' })
  })

  it('GET /ready is 200 on a migrated DB', async () => {
    const res = await app.inject({ method: 'GET', url: '/ready' })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ status: 'ready', checks: { db: 'ok', migrations: 'ok' } })
  })

  it('echoes a valid incoming X-Request-Id and logs it as reqId', async () => {
    const res = await app.inject({ method: 'GET', url: '/health', headers: { 'x-request-id': 'trace-abc.123' } })
    expect(res.headers['x-request-id']).toBe('trace-abc.123')
    // fastifyRequestIdOptions로 만든 앱이어야 로그의 reqId도 같은 값이다(없으면 req-1 같은 카운터가 찍힌다).
    expect(logs.some((l) => l.reqId === 'trace-abc.123')).toBe(true)
    expect(logs.some((l) => typeof l.msg === 'string' && l.msg.includes('fastifyRequestIdOptions'))).toBe(false)
  })

  it('replaces an invalid X-Request-Id instead of reflecting it', async () => {
    const res = await app.inject({ method: 'GET', url: '/health', headers: { 'x-request-id': 'bad id' } })
    const id = res.headers['x-request-id']
    expect(id).not.toBe('bad id')
    expect(id).toMatch(/^[0-9a-f-]{36}$/)
  })
})
