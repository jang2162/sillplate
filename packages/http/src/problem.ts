export type FieldError = {
  path: string
  code: string
  /** 개발자가 읽는 영어 설명. */
  message: string
  /** 사람에게 그대로 보여 줄 현지어 문구. 규칙은 본문의 `userMessage`와 같다(ADR-0006 「세부 코드와 사람에게 보일 문구」). */
  userMessage?: string
}

export type ProblemBody = {
  type: string
  title: string
  status: number
  code: string
  detail?: string
  requestId: string
  errors?: FieldError[]
  reason?: string
  params?: Record<string, unknown>
  userMessage?: string
  [extension: string]: unknown
}

/** 공통 `code`에 덧붙이는 것(ADR-0006 「세부 코드와 사람에게 보일 문구」). */
export type ProblemExtra = {
  /** 개발자가 읽는 영어 설명. */
  detail?: string
  /** 같은 `code`를 더 나누는 고정 이름. 소문자 `snake_case`. 예: `note_not_found`. */
  reason?: string
  /** 화면이 `reason`의 문구에 끼워 넣을 값. */
  params?: Record<string, unknown>
  /** 사람에게 그대로 보여 줄 현지어 문구. 자기 문구표가 없는 클라이언트(CLI, MCP)가 쓴다. */
  userMessage?: string
  /** 그 밖의 확장 필드. 표준 필드와 위 필드를 덮어쓰지 못한다. */
  extensions?: Record<string, unknown>
  /** 응답 헤더(`Retry-After` 등). 본문에는 넣지 않는다. `Content-Type`과 `X-Request-Id`는 덮어쓰지 못한다. */
  headers?: Record<string, string>
}

export type HttpProblemInit = ProblemExtra & {
  status: number
  code: string
  title: string
  errors?: FieldError[]
}

export class HttpProblem extends Error {
  readonly status: number
  readonly code: string
  readonly title: string
  readonly detail?: string
  readonly errors?: FieldError[]
  readonly reason?: string
  readonly params?: Record<string, unknown>
  readonly userMessage?: string
  readonly extensions?: Record<string, unknown>
  readonly headers?: Record<string, string>

  constructor(init: HttpProblemInit) {
    super(init.detail ?? init.title)
    this.name = 'HttpProblem'
    this.status = init.status
    this.code = init.code
    this.title = init.title
    this.detail = init.detail
    this.errors = init.errors
    this.reason = init.reason
    this.params = init.params
    this.userMessage = init.userMessage
    this.extensions = init.extensions
    this.headers = init.headers
  }
}

const toExtra = (extra?: string | ProblemExtra): ProblemExtra | undefined => (typeof extra === 'string' ? { detail: extra } : extra)

/** ADR-0006 「상태 코드와 공통 code」의 상태·code. title과 detail은 영어다. 글자 하나만 넘기면 `detail`이다. */
export const problems = {
  notFound: (extra?: ProblemExtra) => new HttpProblem({ ...extra, status: 404, code: 'not_found', title: 'Not found' }),
  unavailable: (extra?: string | ProblemExtra) =>
    new HttpProblem({ ...toExtra(extra), status: 503, code: 'unavailable', title: 'Service unavailable' }),
  unauthenticated: (extra?: ProblemExtra) =>
    new HttpProblem({ ...extra, status: 401, code: 'unauthenticated', title: 'Authentication required' }),
  permissionDenied: (extra?: ProblemExtra) =>
    new HttpProblem({ ...extra, status: 403, code: 'permission_denied', title: 'Permission denied' }),
  conflict: (extra?: string | ProblemExtra) => new HttpProblem({ ...toExtra(extra), status: 409, code: 'conflict', title: 'Conflict' }),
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
    if (err.reason !== undefined) body.reason = err.reason
    if (err.params !== undefined) body.params = err.params
    if (err.userMessage !== undefined) body.userMessage = err.userMessage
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
