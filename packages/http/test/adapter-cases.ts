import { expect } from 'vitest'

export type AdapterRequest = { method: string; path: string; headers?: Record<string, string>; body?: string }
export type AdapterResponse = { status: number; headers: Record<string, string>; body: string }

export type AdapterCase = {
  name: string
  request: AdapterRequest
  /** true면 이 케이스 동안 readiness 검사가 실패한다. */
  failReady?: boolean
  /** 지정하면 그 어댑터에서만 돈다. */
  only?: 'fastify' | 'hono'
  expected: { status: number; contentType: RegExp; check?: (res: AdapterResponse, json: Record<string, any>) => void }
}

/** 두 어댑터 테스트가 공유하는 readiness 스위치. 각 케이스 전에 failReady로 설정한다. */
export const readinessState = { fail: false }

const problem = /^application\/problem\+json/
const json = /^application\/json/

export const cases: AdapterCase[] = [
  {
    name: 'GET /health is 200',
    request: { method: 'GET', path: '/health' },
    expected: { status: 200, contentType: json, check: (_r, b) => expect(b).toEqual({ status: 'ok' }) },
  },
  {
    name: 'GET /api/config returns public config with no-store',
    request: { method: 'GET', path: '/api/config' },
    expected: {
      status: 200,
      contentType: json,
      check: (r, b) => {
        expect(b).toEqual({ appName: 'demo' })
        expect(r.headers['cache-control']).toBe('no-store')
      },
    },
  },
  {
    name: 'GET /ready ok is 200',
    request: { method: 'GET', path: '/ready' },
    expected: { status: 200, contentType: json, check: (_r, b) => expect(b).toEqual({ status: 'ready', checks: { db: 'ok' } }) },
  },
  {
    name: 'GET /ready failing check is 503 problem whose requestId equals X-Request-Id',
    request: { method: 'GET', path: '/ready' },
    failReady: true,
    expected: {
      status: 503,
      contentType: problem,
      check: (r, b) => {
        expect(b).toMatchObject({ status: 503, code: 'unavailable', checks: { db: 'failed' } })
        expect(b.requestId).toBeTruthy()
        expect(b.requestId).toBe(r.headers['x-request-id'])
        expect(b.type).toBe('https://docs.example.test/errors/unavailable')
      },
    },
  },
  {
    name: 'unknown route is 404 not_found with requestId equal to header',
    request: { method: 'GET', path: '/nope' },
    expected: {
      status: 404,
      contentType: problem,
      check: (r, b) => {
        expect(b).toMatchObject({ status: 404, code: 'not_found' })
        expect(b.requestId).toBeTruthy()
        expect(b.requestId).toBe(r.headers['x-request-id'])
      },
    },
  },
  {
    name: 'ZodError from a service route is 400 validation_failed',
    request: { method: 'GET', path: '/svc/zod' },
    expected: {
      status: 400,
      contentType: problem,
      check: (_r, b) => {
        expect(b).toMatchObject({ status: 400, code: 'validation_failed' })
        expect(b.errors).toHaveLength(1)
        expect(b.errors[0].path).toBe('a')
      },
    },
  },
  {
    name: 'unknown Error is 500 without leaking message or stack',
    request: { method: 'GET', path: '/svc/boom' },
    expected: {
      status: 500,
      contentType: problem,
      check: (r, b) => {
        expect(b).toMatchObject({ status: 500, code: 'internal_error' })
        expect(b.requestId).toBe(r.headers['x-request-id'])
        expect(r.body).not.toContain('password')
        expect(r.body).not.toContain('boom.ts')
        expect(b.detail).toBeUndefined()
      },
    },
  },
  {
    name: 'HttpProblem from a service route keeps status and code',
    request: { method: 'GET', path: '/svc/conflict' },
    expected: { status: 409, contentType: problem, check: (_r, b) => expect(b).toMatchObject({ code: 'conflict', status: 409 }) },
  },
  {
    name: 'incoming X-Request-Id is echoed',
    request: { method: 'GET', path: '/health', headers: { 'x-request-id': 'abc' } },
    expected: { status: 200, contentType: json, check: (r) => expect(r.headers['x-request-id']).toBe('abc') },
  },
  {
    name: 'invalid incoming X-Request-Id is replaced',
    request: { method: 'GET', path: '/nope', headers: { 'x-request-id': 'bad id with spaces' } },
    expected: {
      status: 404,
      contentType: problem,
      check: (r, b) => {
        expect(r.headers['x-request-id']).not.toBe('bad id with spaces')
        expect(b.requestId).toBe(r.headers['x-request-id'])
      },
    },
  },
  {
    name: 'malformed JSON body on a service POST is a 400 problem',
    request: { method: 'POST', path: '/svc/echo', headers: { 'content-type': 'application/json' }, body: '{"a":' },
    expected: {
      status: 400,
      contentType: problem,
      check: (r, b) => {
        expect(b).toMatchObject({ status: 400, code: 'validation_failed' })
        expect(b.requestId).toBe(r.headers['x-request-id'])
      },
    },
  },
  {
    name: 'plain Error carrying .status = 404 is still a 500 (arbitrary errors are not trusted)',
    request: { method: 'GET', path: '/svc/fake-status' },
    expected: { status: 500, contentType: problem, check: (_r, b) => expect(b).toMatchObject({ status: 500, code: 'internal_error' }) },
  },
  {
    name: 'plain Error carrying .statusCode = 404 is still a 500 in hono (statusCode is a Fastify convention only)',
    request: { method: 'GET', path: '/svc/fake-status-code' },
    only: 'hono',
    expected: { status: 500, contentType: problem, check: (_r, b) => expect(b).toMatchObject({ code: 'internal_error' }) },
  },
  {
    name: 'HTTPException(401) maps to 401 unauthenticated',
    request: { method: 'GET', path: '/svc/http-exception-401' },
    only: 'hono',
    expected: { status: 401, contentType: problem, check: (_r, b) => expect(b).toMatchObject({ status: 401, code: 'unauthenticated' }) },
  },
  {
    name: 'HTTPException(503) maps to 503 unavailable',
    request: { method: 'GET', path: '/svc/http-exception-503' },
    only: 'hono',
    expected: { status: 503, contentType: problem, check: (_r, b) => expect(b).toMatchObject({ status: 503, code: 'unavailable' }) },
  },
  {
    name: 'HTTPException(502) stays a 500 internal_error',
    request: { method: 'GET', path: '/svc/http-exception-502' },
    only: 'hono',
    expected: { status: 500, contentType: problem, check: (_r, b) => expect(b).toMatchObject({ status: 500, code: 'internal_error' }) },
  },
  {
    name: 'HTTPException(418) keeps its status with code bad_request',
    request: { method: 'GET', path: '/svc/http-exception-418' },
    only: 'hono',
    expected: { status: 418, contentType: problem, check: (_r, b) => expect(b).toMatchObject({ status: 418, code: 'bad_request' }) },
  },
  {
    name: 'handler returning a raw Response still carries X-Request-Id',
    request: { method: 'GET', path: '/raw', headers: { 'x-request-id': 'raw-1' } },
    only: 'hono',
    expected: { status: 200, contentType: /^text\/plain/, check: (r) => expect(r.headers['x-request-id']).toBe('raw-1') },
  },
  {
    name: 'unsupported media type is 415 bad_request',
    request: { method: 'POST', path: '/svc/echo', headers: { 'content-type': 'application/xml' }, body: '<a/>' },
    only: 'fastify',
    expected: { status: 415, contentType: problem, check: (_r, b) => expect(b).toMatchObject({ status: 415, code: 'bad_request' }) },
  },
  {
    name: 'fastify schema validation failure is 400 validation_failed with errors[]',
    request: { method: 'POST', path: '/svc/schema', headers: { 'content-type': 'application/json' }, body: '{}' },
    only: 'fastify',
    expected: {
      status: 400,
      contentType: problem,
      check: (_r, b) => {
        expect(b).toMatchObject({ status: 400, code: 'validation_failed' })
        expect(b.errors).toEqual([expect.objectContaining({ path: 'name', code: 'required' })])
      },
    },
  },
]
