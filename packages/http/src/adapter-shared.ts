import { HttpProblem, toProblemBody } from './problem.ts'
import type { ProblemBody } from './problem.ts'

export const CORE_PATHS = ['/health', '/ready', '/api/config'] as const
export const REQUEST_ID_HEADER = 'X-Request-Id'
export const PROBLEM_CONTENT_TYPE = 'application/problem+json'

/**
 * 프레임워크가 스스로 던지는 4xx(본문 파싱 실패 등)를 problem으로 옮긴다.
 * Fastify 오류는 statusCode, Hono의 HTTPException은 status를 쓴다. 그 밖의 오류는 toProblemBody가 500으로 처리한다.
 */
export function errorToProblem(err: unknown, ctx: { requestId: string; typeBaseUrl?: string }): { status: number; body: ProblemBody } {
  if (!(err instanceof HttpProblem) && typeof err === 'object' && err !== null) {
    const e = err as { statusCode?: unknown; status?: unknown; name?: unknown }
    const status = typeof e.statusCode === 'number' ? e.statusCode : typeof e.status === 'number' ? e.status : undefined
    // ZodError 등은 자체 status가 없으므로 여기 오지 않는다. 메시지는 응답에 싣지 않는다.
    if (status === 400) {
      return toProblemBody(
        new HttpProblem({ status: 400, code: 'validation_failed', title: 'Validation failed', detail: 'Malformed request.' }),
        ctx,
      )
    }
    if (status !== undefined && status >= 400 && status < 500) {
      return toProblemBody(new HttpProblem({ status, code: 'bad_request', title: 'Bad request' }), ctx)
    }
  }
  return toProblemBody(err, ctx)
}
