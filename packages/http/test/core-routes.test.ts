import { describe, expect, it } from 'vitest'
import { assertNoReservedConflict, createCoreHandlers, isReservedPath } from '../src/index.ts'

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

  it('config is no-store', () => {
    const h = createCoreHandlers({ publicConfig: () => ({ appName: 'x' }), readiness: [] })
    const res = h.config()
    expect(res).toMatchObject({ status: 200, body: { appName: 'x' } })
    expect(res.headers['Cache-Control']).toBe('no-store')
    expect(res.headers['Content-Type']).toBe('application/json')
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
})
