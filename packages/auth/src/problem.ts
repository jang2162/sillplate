import { HttpProblem, problems } from '@sillplate/http'
import type { FieldError } from '@sillplate/http'
import { z } from 'zod'

export const NO_STORE = { 'Cache-Control': 'no-store' }

export const unauthenticated = (reason: string, detail: string) => problems.unauthenticated({ reason, detail })
export const tooMany = (retryAfterMs: number) =>
  new HttpProblem({
    status: 429,
    code: 'rate_limited',
    title: 'Too many requests',
    reason: 'too_many_attempts',
    headers: { 'Retry-After': String(Math.ceil(retryAfterMs / 1000)) },
  })

export function assertValid(errors: (FieldError | null | undefined)[]): void {
  const found = errors.filter((e) => e != null)
  if (found.length > 0) throw new HttpProblem({ status: 400, code: 'validation_failed', title: 'Validation failed', errors: found })
}

export const zodErrors = (issues: readonly { path: PropertyKey[]; message: string }[], prefix: string[] = []): FieldError[] =>
  issues.map((i) => ({ path: [...prefix, ...i.path].map(String).join('.'), code: 'invalid_type', message: i.message }))

/** 꼴이 다르면 400. 어댑터의 오류 처리에 기대지 않는다. */
export function parse<T extends z.ZodType>(schema: T, body: unknown): z.output<T> {
  const parsed = schema.safeParse(body)
  if (!parsed.success) assertValid(zodErrors(parsed.error.issues))
  return parsed.data as z.output<T>
}

export const text = z.string().max(4096)
