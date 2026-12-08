export type FieldError = { path: string; code: string; message: string }

export type ProblemBody = {
  type: string
  title: string
  status: number
  code: string
  detail?: string
  requestId: string
  errors?: FieldError[]
  [extension: string]: unknown
}

export type HttpProblemInit = {
  status: number
  code: string
  title: string
  detail?: string
  errors?: FieldError[]
  extensions?: Record<string, unknown>
}

export class HttpProblem extends Error {
  readonly status: number
  readonly code: string
  readonly title: string
  readonly detail?: string
  readonly errors?: FieldError[]
  readonly extensions?: Record<string, unknown>

  constructor(init: HttpProblemInit) {
    super(init.detail ?? init.title)
    this.name = 'HttpProblem'
    this.status = init.status
    this.code = init.code
    this.title = init.title
    this.detail = init.detail
    this.errors = init.errors
    this.extensions = init.extensions
  }
}

/** ADR-0006 「상태 코드와 공통 code」의 상태·code. title과 detail은 영어다. */
export const problems = {
  notFound: () => new HttpProblem({ status: 404, code: 'not_found', title: 'Not found' }),
  unavailable: (detail?: string) => new HttpProblem({ status: 503, code: 'unavailable', title: 'Service unavailable', detail }),
  unauthenticated: () => new HttpProblem({ status: 401, code: 'unauthenticated', title: 'Authentication required' }),
  permissionDenied: () => new HttpProblem({ status: 403, code: 'permission_denied', title: 'Permission denied' }),
  conflict: (detail?: string) => new HttpProblem({ status: 409, code: 'conflict', title: 'Conflict', detail }),
}

type ZodLikeIssue = { path: PropertyKey[]; code: string; message: string }

// zod 패키지가 중복 설치돼도 동작하도록 instanceof 대신 구조로 판별한다. (zod 의존성도 필요 없다.)
function isZodError(err: unknown): err is Error & { issues: ZodLikeIssue[] } {
  return err instanceof Error && err.name === 'ZodError' && Array.isArray((err as { issues?: unknown }).issues)
}

const snake = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase()

export function toProblemBody(err: unknown, ctx: { requestId: string; typeBaseUrl?: string }): { status: number; body: ProblemBody } {
  const typeOf = (code: string) => (ctx.typeBaseUrl ? `${ctx.typeBaseUrl}/${code}` : 'about:blank')

  if (err instanceof HttpProblem) {
    const body: ProblemBody = {
      ...err.extensions,
      type: typeOf(err.code),
      title: err.title,
      status: err.status,
      code: err.code,
      requestId: ctx.requestId,
    }
    if (err.detail !== undefined) body.detail = err.detail
    if (err.errors) body.errors = err.errors
    return { status: err.status, body }
  }

  if (isZodError(err)) {
    const errors = err.issues.map((i) => ({ path: i.path.map(String).join('.'), code: snake(i.code), message: i.message }))
    return {
      status: 400,
      body: {
        type: typeOf('validation_failed'),
        title: 'Validation failed',
        status: 400,
        code: 'validation_failed',
        detail: `${errors.length} ${errors.length === 1 ? 'field is' : 'fields are'} invalid.`,
        requestId: ctx.requestId,
        errors,
      },
    }
  }

  // 원래 오류의 메시지와 스택은 응답에 넣지 않는다. requestId로 서버 로그를 찾는다.
  return {
    status: 500,
    body: {
      type: typeOf('internal_error'),
      title: 'Internal server error',
      status: 500,
      code: 'internal_error',
      requestId: ctx.requestId,
    },
  }
}
