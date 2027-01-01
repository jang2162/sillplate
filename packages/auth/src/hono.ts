import { HttpProblem } from '@sillplate/http'
import { coreHandler } from '@sillplate/http/hono'
import type { Context, Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { Auth } from './auth.ts'
import type { Session } from './types.ts'
import type { AuthRequest } from './request.ts'

export type MountAuthOptions = {
  /**
   * 첫 설정을 마치기 전에도 열어 둘 화면 파일인지. 소문자로 맞춘 경로를 받는다. 기본은 `/api/` 밖의 모든 GET이다.
   * 로그인 없이 읽히는 주소(`/s/…`)가 `/api/` 밖에 있으면 여기서 뺀다.
   */
  pages?: (path: string) => boolean
}

/** 본문은 키와 비밀번호뿐이다. */
const BODY_LIMIT = 64 * 1024

type Socket = { remoteAddress?: string; encrypted?: boolean }
type Bindings = { incoming?: { socket?: Socket } }

/** 소켓은 `@hono/node-server`에서만 얻는다. 없으면 모든 사람을 한 주소로 세고 `X-Forwarded-*`를 믿지 않는다. */
export function toAuthRequest(c: Context, body?: unknown): AuthRequest {
  const env = c.env as (Bindings & { server?: Bindings }) | undefined
  const socket = (env?.server ?? env)?.incoming?.socket
  return {
    method: c.req.method,
    // c.req.path는 일부만 푼 값이다. 푸는 것은 받는 쪽이 한다.
    path: new URL(c.req.url).pathname,
    headers: c.req.header(),
    remoteAddress: socket?.remoteAddress,
    encrypted: socket?.encrypted === true,
    body,
  }
}

const sendCookies = (c: Context, cookies: string[]) => {
  for (const cookie of cookies) c.header('set-cookie', cookie, { append: true })
}

/**
 * `hono/body-limit`을 쓰지 않는다. 길이를 적지 않은 본문을 전역 `Request`로 다시 싸는데, `overrideGlobalObjects: false`로 띄운
 * `@hono/node-server`의 요청은 그렇게 쌀 수 없어 500이 된다.
 */
async function limitedText(c: Context): Promise<string> {
  const tooLarge = () => new HTTPException(413)
  if (Number(c.req.header('content-length')) > BODY_LIMIT) throw tooLarge()
  const { body } = c.req.raw
  if (!body) return ''
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of body as ReadableStream<Uint8Array> & AsyncIterable<Uint8Array>) {
    size += chunk.byteLength
    // 던지면 나머지를 읽지 않는다.
    if (size > BODY_LIMIT) throw tooLarge()
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function jsonBody(c: Context): Promise<unknown> {
  const text = await limitedText(c)
  if (text === '') return undefined
  try {
    return JSON.parse(text)
  } catch {
    throw new HttpProblem({ status: 400, code: 'validation_failed', title: 'Validation failed', detail: 'Malformed request.' })
  }
}

/** `mountCore` 뒤, 서비스의 라우트 앞에 부른다. `/api/auth/*`를 달고, 첫 설정을 마치기 전의 요청을 막는다. */
export function mountAuth(app: Hono<any>, auth: Auth, opts: MountAuthOptions = {}): void {
  app.use('*', async (c, next) => {
    await auth.gate(toAuthRequest(c), opts.pages)
    await next()
  })
  for (const { method, path, handle } of auth.routes) {
    const handler = coreHandler(async (c: Context) => {
      const { status, headers, cookies, body } = await handle(toAuthRequest(c, method === 'POST' ? await jsonBody(c) : undefined))
      sendCookies(c, cookies)
      for (const [name, value] of Object.entries(headers)) c.header(name, value)
      return body === undefined ? c.body(null, status as 204) : c.json(body, status as 200)
    })
    if (method === 'GET') app.get(path, handler)
    else app.post(path, handler)
  }
}

/**
 * 세션 쿠키로 로그인한 사람. 없으면 null. 서비스가 자기 토큰(`Authorization`)을 먼저 확인하고, 없을 때 부른다.
 * 상태를 바꾸는 요청이 다른 화면에서 왔으면 403을 던진다. 기간을 늘린 쿠키는 응답에 실어 준다.
 */
export async function sessionOf(auth: Auth, c: Context): Promise<Session | null> {
  const { value, cookies } = await auth.authenticate(toAuthRequest(c))
  sendCookies(c, cookies)
  return value
}
