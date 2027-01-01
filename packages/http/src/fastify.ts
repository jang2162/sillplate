import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { applyMapError, CORE_PATHS, errorToProblem, problemHeaders, PROBLEM_CONTENT_TYPE, REQUEST_ID_HEADER } from './adapter-shared.ts'
import type { FrameworkError, MapError } from './adapter-shared.ts'
import { createCoreHandlers } from './core-routes.ts'
import type { CoreHttpOptions, CoreResponse } from './core-routes.ts'
import { problems, toProblemBody } from './problem.ts'
import type { FieldError } from './problem.ts'
import { resolveRequestId } from './request-id.ts'
import { assertNoReservedConflict, reservedExceptions } from './reserved.ts'

const DEFAULT_ID = /^req-[0-9a-z]+$/

type CoreRouteConfig = { sillplateCore?: boolean }

function send(reply: FastifyReply, res: CoreResponse): FastifyReply {
  for (const [k, v] of Object.entries(res.headers)) void reply.header(k, v)
  return reply.code(res.status).send(res.body)
}

function sendProblem(reply: FastifyReply, status: number, body: unknown): FastifyReply {
  // 명시한 Content-Type은 Fastify가 덮어쓰지 않는다. charset이 붙을 수 있다.
  return reply.code(status).header('Content-Type', PROBLEM_CONTENT_TYPE).send(body)
}

/**
 * Fastify 생성 옵션에 펼쳐 넣는다: `Fastify({ ...fastifyRequestIdOptions })`.
 * 검증한 요청 ID가 로그의 reqId와 응답 헤더에 같이 들어간다. `requestIdHeader`는 원문을 검증 없이 반사하므로 쓰지 않는다(ADR-0008 「요청 ID 규칙」).
 */
export const fastifyRequestIdOptions = {
  genReqId: (req: { headers: Record<string, string | string[] | undefined> }) => {
    const h = req.headers['x-request-id']
    return resolveRequestId(typeof h === 'string' ? h : undefined)
  },
  requestIdHeader: false as const,
}

type FastifyValidationIssue = { instancePath?: string; keyword?: string; message?: string; params?: { missingProperty?: string } }

function fastifyError(err: unknown): FrameworkError | undefined {
  if (!(err instanceof Error)) return undefined
  const e = err as Error & { statusCode?: unknown; validation?: unknown }
  if (typeof e.statusCode !== 'number') return undefined
  const validation = Array.isArray(e.validation)
    ? (e.validation as FastifyValidationIssue[]).map((v): FieldError => {
        const base = (v.instancePath ?? '').split('/').filter(Boolean)
        if (v.params?.missingProperty) base.push(v.params.missingProperty)
        return { path: base.join('.'), code: v.keyword ?? 'invalid', message: v.message ?? 'Invalid value.' }
      })
    : undefined
  return { status: e.statusCode, validation }
}

export type FastifyCoreOptions = CoreHttpOptions & {
  typeBaseUrl?: string
  /**
   * `false`면 404 처리기를 달지 않는다. 기본은 `true`. Fastify는 한 자리에 404 처리기를 하나만 받으므로, 화면(SPA)을 같은 서버에서
   * 내는 앱은 끄고 직접 단다. API 경로에서는 그 처리기 안에서 `throw problems.notFound()`를 하면 core의 오류 형식으로 나간다.
   */
  notFoundHandler?: boolean
  /**
   * 예약 경로 검사에서 뺄 라우트. 이미 있는 로그인이 `/api/auth/*`를 쓰는 앱처럼, core를 들이기 전부터 쓰던 경로에만 쓴다(ADR-0006 「경로」).
   * 라우트 패턴 그대로나 그 아래 전체를 뜻하는 `<경로>/*`를 적는다.
   */
  allowReserved?: readonly string[]
  /**
   * `HttpProblem`이 아닌 오류를 옮긴다. DB에 닿지 못한 오류를 503으로 답하는 데 쓴다(`@sillplate/db`의 `databaseFailure`).
   * 5xx로 옮긴 것도 원래 오류를 로그에 남긴다.
   */
  mapError?: MapError
}

/**
 * 서비스 라우트보다 먼저 부른다. onRoute 훅은 이 호출 뒤에 등록되는 라우트만 검사한다.
 * 앱은 `Fastify({ ...fastifyRequestIdOptions })`로 만든다. 없으면 요청 ID는 검증해서 쓰지만 로그의 reqId와 어긋나, 한 번 경고한다.
 */
export async function registerCore(app: FastifyInstance, opts: FastifyCoreOptions): Promise<void> {
  const { typeBaseUrl } = opts
  const isException = reservedExceptions(opts.allowReserved)
  const handlers = createCoreHandlers(opts)

  // 서비스 라우트가 예약 경로를 쓰면 등록 시점에 막는다. core 라우트는 config 표식으로 건너뛴다(훅·라우트 등록 순서와 무관하게).
  app.addHook('onRoute', (route) => {
    if ((route.config as CoreRouteConfig | undefined)?.sillplateCore || isException(route.url)) return
    assertNoReservedConflict([route.url], [])
  })

  // fastifyRequestIdOptions(genReqId)가 기본 경로이고, 이 훅은 그것 없이 만든 앱에서도 ID를 검증하는 대비책이다.
  let warned = false
  app.addHook('onRequest', async (request: FastifyRequest, reply) => {
    // request.id는 앱 설정에 따라 원문 헤더, 커스텀 값, 기본 카운터(req-<base36>)일 수 있다.
    // 검증을 통과하고 기본 카운터가 아닌 값은 그대로 쓴다. 아니면 헤더에서 다시 정한다(원문을 반사하지 않는다, ADR-0008 「요청 ID 규칙」).
    const trusted = resolveRequestId(request.id) === request.id && !DEFAULT_ID.test(request.id)
    if (!trusted) {
      const incoming = request.headers['x-request-id']
      const resolved = resolveRequestId(typeof incoming === 'string' ? incoming : undefined)
      // 해석한 값이 이미 request.id와 같으면(클라이언트가 req-… 형식 ID를 보낸 올바른 앱) 설정 문제가 아니므로 경고하지 않는다.
      if (resolved !== request.id) {
        ;(request as { id: string }).id = resolved
        if (!warned) {
          warned = true
          app.log.warn('fastifyRequestIdOptions 없이 만든 Fastify 앱입니다. 로그의 reqId가 응답의 X-Request-Id와 다를 수 있습니다.')
        }
      }
    }
    void reply.header(REQUEST_ID_HEADER, request.id)
  })

  const config: CoreRouteConfig = { sillplateCore: true }
  app.get(CORE_PATHS[0], { config }, async (_req, reply) => send(reply, handlers.health()))
  app.get(CORE_PATHS[1], { config }, async (req, reply) => send(reply, await handlers.ready({ requestId: req.id, typeBaseUrl })))
  app.get(CORE_PATHS[2], { config }, async (_req, reply) => send(reply, await handlers.config()))

  app.setErrorHandler((err, req, reply) => {
    const mapped = applyMapError(err, opts.mapError)
    const { status, body } = errorToProblem(mapped, { requestId: req.id, typeBaseUrl }, fastifyError(mapped))
    if (status >= 500) req.log.error({ err }, 'unhandled error')
    for (const [name, value] of problemHeaders(mapped)) void reply.header(name, value)
    return sendProblem(reply, status, body)
  })

  if (opts.notFoundHandler === false) return
  app.setNotFoundHandler((req, reply) => {
    const { status, body } = toProblemBody(problems.notFound(), { requestId: req.id, typeBaseUrl })
    return sendProblem(reply, status, body)
  })
}
