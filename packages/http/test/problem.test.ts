import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { HttpProblem, problems, toProblemBody } from '../src/index.ts'

const ctx = { requestId: 'req-1' }

describe('toProblemBody', () => {
  it('ZodError becomes 400 validation_failed with field errors', () => {
    const result = z.object({ user: z.object({ email: z.email() }) }).safeParse({ user: { email: 'nope' } })
    if (result.success) throw new Error('expected failure')
    const { status, body } = toProblemBody(result.error, ctx)
    expect(status).toBe(400)
    expect(body).toMatchObject({
      status: 400,
      code: 'validation_failed',
      title: 'Validation failed',
      requestId: 'req-1',
      type: 'about:blank',
    })
    expect(body.errors).toEqual([{ path: 'user.email', code: 'invalid_format', message: expect.any(String) }])
  })

  it('unknown error becomes 500 without internals', () => {
    const { status, body } = toProblemBody(new Error('secret SQL: SELECT * FROM users'), ctx)
    expect(status).toBe(500)
    expect(body.code).toBe('internal_error')
    expect(body.detail).toBeUndefined()
    const json = JSON.stringify(body)
    expect(json).not.toContain('secret SQL')
    expect(json).not.toContain('stack')
  })

  it('type uses base url', () => {
    const { body } = toProblemBody(problems.notFound(), { requestId: 'r', typeBaseUrl: 'https://docs.example.com/errors' })
    expect(body.type).toBe('https://docs.example.com/errors/not_found')
    expect(body.status).toBe(404)
  })

  it('HttpProblem keeps extensions', () => {
    const err = new HttpProblem({
      status: 402,
      code: 'limit_exceeded',
      title: 'Limit exceeded',
      detail: 'Too many seats.',
      extensions: { resource: 'seats' },
    })
    const { status, body } = toProblemBody(err, ctx)
    expect(status).toBe(402)
    expect(body).toMatchObject({ code: 'limit_exceeded', detail: 'Too many seats.', resource: 'seats', requestId: 'req-1' })
  })
})

describe('problems', () => {
  it('match ADR-0006 「상태 코드와 공통 code」', () => {
    expect(
      [problems.unavailable(), problems.unauthenticated(), problems.permissionDenied(), problems.conflict('dup')].map((p) => [
        p.status,
        p.code,
      ]),
    ).toEqual([
      [503, 'unavailable'],
      [401, 'unauthenticated'],
      [403, 'permission_denied'],
      [409, 'conflict'],
    ])
  })
})
