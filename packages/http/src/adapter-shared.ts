import { HttpProblem, problems, toProblemBody } from './problem.ts'
import type { FieldError, ProblemBody } from './problem.ts'

export const CORE_PATHS = ['/health', '/ready', '/api/config'] as const
export const REQUEST_ID_HEADER = 'X-Request-Id'
export const PROBLEM_CONTENT_TYPE = 'application/problem+json'

/** 프레임워크가 스스로 만든 오류에서 읽은 정보. 어댑터가 신뢰할 수 있는 오류만 이 모양으로 넘긴다. */
export type FrameworkError = { status: number; validation?: FieldError[] }

// ADR-0006 「상태 코드와 공통 code」의 상태별 code. 표에 없는 4xx는 bad_request로 상태를 그대로 둔다.
const KNOWN: Record<number, { code: string; title: string }> = {
  400: { code: 'validation_failed', title: 'Validation failed' },
  401: { code: 'unauthenticated', title: 'Authentication required' },
  403: { code: 'permission_denied', title: 'Permission denied' },
  404: { code: 'not_found', title: 'Not found' },
  409: { code: 'conflict', title: 'Conflict' },
  412: { code: 'precondition_failed', title: 'Precondition failed' },
  429: { code: 'rate_limited', title: 'Too many requests' },
}

/**
 * fw가 있으면 프레임워크가 낸 오류로 보고 매핑한다. 4xx는 상태별 code로, 503은 unavailable로, 그 밖의 5xx는 internal_error(500)로 옮긴다. 어댑터는 Hono의 HTTPException, Fastify의 statusCode 오류처럼
 * 프레임워크 규약을 따르는 오류에만 fw를 만들어 준다. 임의 오류의 status 속성은 믿지 않는다(500으로 처리).
 */
export function errorToProblem(
  err: unknown,
  ctx: { requestId: string; typeBaseUrl?: string },
  fw?: FrameworkError,
): { status: number; body: ProblemBody } {
  if (err instanceof HttpProblem || fw === undefined || fw.status < 400) return toProblemBody(err, ctx)
  // 프레임워크가 낸 5xx 중 503만 ADR-0006 「상태 코드와 공통 code」의 unavailable로 옮기고, 나머지는 내부 오류(500)로 둔다.
  if (fw.status === 503) return toProblemBody(problems.unavailable(), ctx)
  if (fw.status >= 500) return toProblemBody(err, ctx)
  const known = KNOWN[fw.status] ?? { code: 'bad_request', title: 'Bad request' }
  const problem = new HttpProblem({
    status: fw.status,
    code: known.code,
    title: known.title,
    // 파서·프레임워크 메시지는 응답에 싣지 않는다.
    detail: fw.status === 400 && !fw.validation ? 'Malformed request.' : undefined,
    errors: fw.status === 400 ? fw.validation : undefined,
  })
  return toProblemBody(problem, ctx)
}
