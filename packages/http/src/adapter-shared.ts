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

/** `HttpProblem`이 아닌 오류를 옮길 기회. `undefined`면 하던 대로 처리한다. */
export type MapError = (err: unknown) => HttpProblem | undefined

/** `mapError`가 던지면 원래 오류를 하던 대로 처리한다. 오류 처리기가 다시 실패하면 응답의 형식이 깨진다. */
export function applyMapError(err: unknown, mapError: MapError | undefined): unknown {
  if (!mapError || err instanceof HttpProblem) return err
  try {
    return mapError(err) ?? err
  } catch {
    return err
  }
}

const FIXED_HEADERS = new Set(['content-type', REQUEST_ID_HEADER.toLowerCase()])

/** 오류가 실으려는 응답 헤더. core가 정하는 헤더는 뺀다. */
export function problemHeaders(err: unknown): [string, string][] {
  if (!(err instanceof HttpProblem) || !err.headers) return []
  return Object.entries(err.headers).filter(([name]) => !FIXED_HEADERS.has(name.toLowerCase()))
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
