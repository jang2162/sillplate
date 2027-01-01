import type { Context, Handler, Hono, MiddlewareHandler } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { applyMapError, CORE_PATHS, errorToProblem, problemHeaders, PROBLEM_CONTENT_TYPE, REQUEST_ID_HEADER } from './adapter-shared.ts'
import type { MapError } from './adapter-shared.ts'
import type { AddressOf } from './client-address.ts'
import { createCoreHandlers } from './core-routes.ts'
import type { CoreHttpOptions, CoreResponse } from './core-routes.ts'
import { problems, toProblemBody } from './problem.ts'
import { resolveRequestId } from './request-id.ts'
import { assertNoReservedConflict, reservedExceptions } from './reserved.ts'

/** pino 호환 모양. http 패키지는 pino에 의존하지 않는다. */
export type ErrorLogger = { error(obj: object, msg?: string): void }

export type HonoCoreOptions = CoreHttpOptions & {
  typeBaseUrl?: string
  logger?: ErrorLogger
  /**
   * `HttpProblem`이 아닌 오류를 옮긴다. DB에 닿지 못한 오류를 503으로 답하는 데 쓴다(`@sillplate/db`의 `databaseFailure`).
   * 5xx로 옮긴 것도 원래 오류를 로그에 남긴다.
   */
  mapError?: MapError
}

type CoreVariables = { Variables: { requestId: string } }

// checkRoutes가 core 핸들러를 서비스 라우트와 구별하는 표식. 같은 경로·메서드의 서비스 라우트도 잡는다.
const coreHandlers = new WeakSet<object>()

/** 다른 core 패키지가 예약 경로에 다는 핸들러의 표식(`@sillplate/auth`의 `/api/auth/*`). 서비스의 라우트에는 쓰지 않는다. */
export function coreHandler<H extends Handler | MiddlewareHandler>(handler: H): H {
  coreHandlers.add(handler)
  return handler
}

function requestIdOf(c: Context): string {
  // 미들웨어가 못 돈 경로(드물다)에서도 헤더와 본문이 같은 값을 갖게 한다.
  const existing = (c as Context<CoreVariables>).get('requestId')
  if (existing) return existing
  const id = resolveRequestId(c.req.header('x-request-id'))
  c.set('requestId', id)
  return id
}

function respond(c: Context, res: CoreResponse) {
  for (const [k, v] of Object.entries(res.headers)) c.header(k, v)
  return c.body(JSON.stringify(res.body), res.status as 200)
}

function problemResponse(c: Context, status: number, body: unknown) {
  c.header('Content-Type', PROBLEM_CONTENT_TYPE)
  c.header(REQUEST_ID_HEADER, requestIdOf(c))
  return c.body(JSON.stringify(body), status as 400)
}

/**
 * 서비스 라우트보다 먼저 부른다. 미들웨어는 이후에 등록된 라우트에만 적용된다. 예약 경로 검사는 라우트를 다 붙인 뒤 `checkRoutes`로 한다.
 *
 * 404 처리기는 나중에 부른 `app.notFound()`가 이긴다. 화면(SPA)을 함께 내는 앱은 이 호출 뒤에 자기 처리기를 단다.
 *
 * 요청 본문은 `validator('json', …)`(zod 검증기)로 읽는다. 깨진 JSON에 `c.req.json()`을 바로 쓰면 SyntaxError가 던져져 500으로 매핑된다.
 */
export function mountCore(app: Hono<any>, opts: HonoCoreOptions): void {
  const { typeBaseUrl } = opts
  const logger = opts.logger
  const handlers = createCoreHandlers(opts)

  app.use('*', async (c, next) => {
    const id = requestIdOf(c)
    await next()
    // 핸들러가 new Response()를 돌려줘도 헤더가 남도록 응답이 정해진 뒤에 붙인다.
    c.header(REQUEST_ID_HEADER, id)
  })

  const health = (c: Context) => respond(c, handlers.health())
  const ready = async (c: Context) => respond(c, await handlers.ready({ requestId: requestIdOf(c), typeBaseUrl }))
  const config = async (c: Context) => respond(c, await handlers.config())
  for (const h of [health, ready, config]) coreHandler(h)
  app.get(CORE_PATHS[0], health)
  app.get(CORE_PATHS[1], ready)
  app.get(CORE_PATHS[2], config)

  app.onError((err, c) => {
    const requestId = requestIdOf(c)
    const mapped = applyMapError(err, opts.mapError)
    const { status, body } = errorToProblem(
      mapped,
      { requestId, typeBaseUrl },
      mapped instanceof HTTPException ? { status: mapped.status } : undefined,
    )
    // 응답에는 싣지 않는다. logger를 안 주면 console.error로 남긴다.
    if (status >= 500) {
      if (logger) logger.error({ err, requestId }, 'unhandled error')
      else console.error(err)
    }
    for (const [name, value] of problemHeaders(mapped)) c.header(name, value)
    return problemResponse(c, status, body)
  })

  app.notFound((c) => {
    const { status, body } = toProblemBody(problems.notFound(), { requestId: requestIdOf(c), typeBaseUrl })
    return problemResponse(c, status, body)
  })
}

/**
 * 서비스가 라우트를 다 붙인 뒤 부른다. core 핸들러가 아닌 라우트와 미들웨어 경로(`use`)가 예약 경로를 쓰면 던진다.
 * `allowReserved`는 이미 있는 로그인이 `/api/auth/*`를 쓰는 앱처럼, core를 들이기 전부터 쓰던 경로에만 쓴다(ADR-0006 「경로」).
 * 라우트 패턴 그대로나 그 아래 전체를 뜻하는 `<경로>/*`를 적는다.
 */
export function checkRoutes(app: Hono<any>, opts: { allowReserved?: readonly string[] } = {}): void {
  const isException = reservedExceptions(opts.allowReserved)
  const paths = app.routes
    .filter((r) => !coreHandlers.has(r.handler))
    .map((r) => r.path)
    .filter((path) => !isException(path))
  assertNoReservedConflict(paths, [])
}

/**
 * 클라이언트 IP. `addressOf`는 `clientAddress(config.TRUST_PROXY)`다. 소켓은 `@hono/node-server`에서만 얻는다.
 * 소켓이 없으면(시험의 `app.request`, 다른 실행 환경) `undefined`다.
 */
export function clientIp(c: Context, addressOf: AddressOf): string | undefined {
  type Bindings = { incoming?: { socket?: { remoteAddress?: string } } }
  const env = c.env as (Bindings & { server?: Bindings }) | undefined
  const { incoming } = env?.server ?? env ?? {}
  return addressOf({ remoteAddress: incoming?.socket?.remoteAddress, headers: { 'x-forwarded-for': c.req.header('x-forwarded-for') } })
}
