import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { CORE_PATHS, errorToProblem, PROBLEM_CONTENT_TYPE, REQUEST_ID_HEADER } from './adapter-shared.ts'
import { createCoreHandlers } from './core-routes.ts'
import type { CoreHttpOptions, CoreResponse } from './core-routes.ts'
import { problems, toProblemBody } from './problem.ts'
import { resolveRequestId } from './request-id.ts'
import { assertNoReservedConflict } from './reserved.ts'

type CoreRouteConfig = { sillplateCore?: boolean }

function send(reply: FastifyReply, res: CoreResponse): FastifyReply {
  for (const [k, v] of Object.entries(res.headers)) void reply.header(k, v)
  return reply.code(res.status).send(res.body)
}

function sendProblem(reply: FastifyReply, status: number, body: unknown): FastifyReply {
  // 명시한 Content-Type은 Fastify가 덮어쓰지 않는다. charset이 붙을 수 있다.
  return reply.code(status).header('Content-Type', PROBLEM_CONTENT_TYPE).send(body)
}

export async function registerCore(app: FastifyInstance, opts: CoreHttpOptions & { typeBaseUrl?: string }): Promise<void> {
  const { typeBaseUrl } = opts
  const handlers = createCoreHandlers(opts)

  // 서비스 라우트가 예약 경로를 쓰면 등록 시점에 막는다. core 라우트는 config 표식으로 건너뛴다(훅·라우트 등록 순서와 무관하게).
  app.addHook('onRoute', (route) => {
    if ((route.config as CoreRouteConfig | undefined)?.sillplateCore) return
    assertNoReservedConflict([route.url], [])
  })

  // genReqId·requestIdHeader 대신 훅으로 정해 두 프레임워크의 동작을 맞춘다.
  app.addHook('onRequest', async (request: FastifyRequest, reply) => {
    const id = resolveRequestId(request.headers['x-request-id'] as string | undefined)
    ;(request as { id: string }).id = id
    void reply.header(REQUEST_ID_HEADER, id)
  })

  const config: CoreRouteConfig = { sillplateCore: true }
  app.get(CORE_PATHS[0], { config }, async (_req, reply) => send(reply, handlers.health()))
  app.get(CORE_PATHS[1], { config }, async (req, reply) => send(reply, await handlers.ready({ requestId: req.id, typeBaseUrl })))
  app.get(CORE_PATHS[2], { config }, async (_req, reply) => send(reply, handlers.config()))

  app.setErrorHandler((err, req, reply) => {
    const { status, body } = errorToProblem(err, { requestId: req.id, typeBaseUrl })
    if (status >= 500) req.log.error({ err }, 'unhandled error')
    return sendProblem(reply, status, body)
  })

  app.setNotFoundHandler((req, reply) => {
    const { status, body } = toProblemBody(problems.notFound(), { requestId: req.id, typeBaseUrl })
    return sendProblem(reply, status, body)
  })
}
