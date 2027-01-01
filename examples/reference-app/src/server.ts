import type { Auth } from '@sillplate/auth'
import { registerAuth, sessionOf } from '@sillplate/auth/fastify'
import { publicConfig } from '@sillplate/config'
import { databaseFailure, dbReadiness } from '@sillplate/db'
import type { DbHandle } from '@sillplate/db'
import { problems } from '@sillplate/http'
import { fastifyRequestIdOptions, registerCore } from '@sillplate/http/fastify'
import type { createLogger } from '@sillplate/telemetry'
import Fastify from 'fastify'
import type { FastifyBaseLogger, FastifyInstance } from 'fastify'
import { SOURCES } from './auth.ts'
import { schema } from './config.ts'
import type { AppConfig } from './config.ts'

export type ServerDeps = {
  config: AppConfig
  auth: Auth
  /** `/ready`만 쓰는 풀(`createProbeDb`). */
  probe: DbHandle['pool']
  logger: ReturnType<typeof createLogger>
}

export async function buildServer(deps: ServerDeps): Promise<FastifyInstance> {
  const { config, auth, probe } = deps
  // pino Logger로 두면 인스턴스의 로거 타입이 registerCore가 받는 FastifyInstance와 맞지 않는다.
  const logger: FastifyBaseLogger = deps.logger
  // 요청 ID 옵션을 펼쳐 넣어야 로그의 reqId와 응답의 X-Request-Id가 같다(ADR-0008 「요청 ID 규칙」).
  const app = Fastify({
    ...fastifyRequestIdOptions,
    loggerInstance: logger,
    ...(config.TRUST_PROXY ? { trustProxy: config.TRUST_PROXY } : {}),
  })
  // 서비스 라우트보다 먼저 등록해야 예약 경로 충돌 검사가 서비스 라우트에 걸린다.
  await registerCore(app, {
    publicConfig: async () => ({ ...publicConfig(config, schema), ...(await auth.publicConfig()) }),
    readiness: dbReadiness(probe, SOURCES),
    // DB에 닿지 못한 것은 기다리면 될 일이라 서버 고장(500)이 아니라 503이다.
    mapError: (err) =>
      databaseFailure(err) ? problems.unavailable({ reason: 'database_unavailable', headers: { 'Retry-After': '5' } }) : undefined,
  })
  // 서비스 라우트보다 먼저 달아야 첫 설정을 마치기 전의 요청을 막는다.
  await registerAuth(app, auth)
  app.get('/api/v1/hello', async (request, reply) => {
    // 토큰을 받는 서비스는 여기서 `Authorization`을 먼저 확인하고, 없을 때 세션을 본다.
    const session = await sessionOf(auth, request, reply)
    if (!session) throw problems.unauthenticated()
    return { message: `${config.REFAPP_GREETING}, ${session.user.name}` }
  })
  return app
}
