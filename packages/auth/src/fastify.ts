import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Auth } from './auth.ts'
import type { Session } from './engine.ts'
import type { AuthRequest } from './request.ts'

export type RegisterAuthOptions = {
  /**
   * 첫 설정을 마치기 전에도 열어 둘 화면 파일인지. 소문자로 맞춘 경로를 받는다. 기본은 `/api/` 밖의 모든 GET이다.
   * 로그인 없이 읽히는 주소(`/s/…`)가 `/api/` 밖에 있으면 여기서 뺀다.
   */
  pages?: (path: string) => boolean
}

/** 본문은 키와 비밀번호뿐이다. */
const BODY_LIMIT = 64 * 1024

export function toAuthRequest(request: FastifyRequest): AuthRequest {
  return {
    method: request.method,
    path: request.url.split('?', 1)[0]!,
    headers: request.headers,
    // request.ip는 이미 X-Forwarded-For를 푼 값이다. 여기서는 바로 앞의 상대가 필요하다.
    remoteAddress: request.socket.remoteAddress,
    encrypted: 'encrypted' in request.socket && request.socket.encrypted === true,
    body: request.body,
  }
}

const sendCookies = (reply: FastifyReply, cookies: string[]) => {
  // Fastify는 Set-Cookie를 덮어쓰지 않고 더한다.
  for (const cookie of cookies) void reply.header('set-cookie', cookie)
}

/** `registerCore` 뒤, 서비스의 라우트 앞에 부른다. `/api/auth/*`를 달고, 첫 설정을 마치기 전의 요청을 막는다. */
export async function registerAuth(app: FastifyInstance, auth: Auth, opts: RegisterAuthOptions = {}): Promise<void> {
  app.addHook('onRequest', async (request) => auth.gate(toAuthRequest(request), opts.pages))
  // core 라우트의 표식이다. `registerCore`의 예약 경로 검사가 이것을 보고 건너뛴다.
  const config = { sillplateCore: true }
  for (const { method, path, handle } of auth.routes) {
    app.route({
      method,
      url: path,
      config,
      bodyLimit: BODY_LIMIT,
      handler: async (request, reply) => {
        const { status, headers, cookies, body } = await handle(toAuthRequest(request))
        sendCookies(reply, cookies)
        return reply.code(status).headers(headers).send(body)
      },
    })
  }
}

/**
 * 세션 쿠키로 로그인한 사람. 없으면 null. 서비스가 자기 토큰(`Authorization`)을 먼저 확인하고, 없을 때 부른다.
 * 상태를 바꾸는 요청이 다른 화면에서 왔으면 403을 던진다. 기간을 늘린 쿠키는 응답에 실어 준다.
 */
export async function sessionOf(auth: Auth, request: FastifyRequest, reply: FastifyReply): Promise<Session | null> {
  const { value, cookies } = await auth.authenticate(toAuthRequest(request))
  sendCookies(reply, cookies)
  return value
}
