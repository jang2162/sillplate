import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage } from 'node:http'

/** 어댑터가 프레임워크의 요청을 이 모양으로 옮긴다. */
export type AuthRequest = {
  method: string
  /** 물음표 앞까지. */
  path: string
  headers: Readonly<Record<string, string | string[] | undefined>>
  /** 소켓의 상대 주소. */
  remoteAddress?: string
  /** 이 서버가 TLS를 직접 받은 연결인가. */
  encrypted?: boolean
  /** JSON을 푼 본문. */
  body?: unknown
}

/** 프레임워크를 거치지 않는 요청. `ws`와 `socket.io`는 악수를 이 모양으로 준다. 본문은 읽지 않는다. */
export function fromIncoming({ method = 'GET', url = '/', headers, socket }: IncomingMessage): AuthRequest {
  return {
    method,
    path: url.split('?', 1)[0]!,
    headers,
    remoteAddress: socket.remoteAddress,
    encrypted: 'encrypted' in socket && socket.encrypted === true,
  }
}

export function header(request: AuthRequest, name: string): string | undefined {
  const value = request.headers[name]
  return Array.isArray(value) ? value.join(', ') : value
}

/** 소문자와 퓨니코드로 맞춘 호스트 이름. 읽지 못하면(`Origin: null` 등) null. 포트와 스킴은 프록시 뒤에서 달라지므로 보지 않는다. */
const hostnameOf = (url: string): string | null => (URL.canParse(url) ? new URL(url).hostname : null)

/**
 * 다른 화면이 시킨 브라우저의 요청인가. 쿠키는 브라우저가 스스로 실어 「누구의 브라우저인가」만 말한다.
 * `SameSite=Lax`는 같은 상위 도메인의 다른 서브도메인을 막지 않으므로 이것으로 가른다.
 *
 * `Sec-Fetch-Site`는 브라우저가 이미 견준 결과라 프록시가 `Host`를 바꿔도 흔들리지 않는다. HTTPS와 localhost에서만 온다.
 * 없으면 `Origin`의 호스트를 견준다. 둘 다 없으면 브라우저의 화면이 아니다.
 * `X-Forwarded-Host`는 믿는 프록시인지 가리지 않고 읽는다. 화면의 코드는 CORS 사전 요청 없이 이 머리말을 싣지 못하고,
 * 요청을 직접 지어 보내는 쪽은 `Origin`도 뺄 수 있다.
 */
export function fromAnotherOrigin(request: AuthRequest, publicUrl: string): boolean {
  const site = header(request, 'sec-fetch-site')
  if (site !== undefined) return site !== 'same-origin' && site !== 'none'
  const origin = header(request, 'origin')
  if (origin === undefined) return false
  const from = hostnameOf(origin)
  if (from === null) return true
  const hosts = [header(request, 'host') ?? '', ...(header(request, 'x-forwarded-host') ?? '').split(',')]
  return ![publicUrl, ...hosts.map((host) => `http://${host.trim()}`)].some((url) => hostnameOf(url) === from)
}

/**
 * 비밀값을 `https`로 받았는가(ADR-0011 「설정을 마치기 전의 서버」).
 * 브라우저의 `Origin`이 있으면 그 스킴이 답이다. 없으면 TLS 소켓이거나, **믿는 프록시가** 보낸 `X-Forwarded-Proto`의 마지막 값만 본다.
 */
export function cameOverHttps(request: AuthRequest, trusts: (address: string | undefined) => boolean): boolean {
  const origin = header(request, 'origin')
  if (origin !== undefined && origin !== 'null') return /^https:/i.test(origin)
  if (request.encrypted) return true
  return forwardedProto(request, trusts) === 'https'
}

/** 믿는 프록시가 말한 마지막 스킴. 믿지 않는 쪽의 말은 없는 것으로 본다. */
const forwardedProto = (request: AuthRequest, trusts: (address: string | undefined) => boolean): string | undefined =>
  trusts(request.remoteAddress) ? header(request, 'x-forwarded-proto')?.split(',').at(-1)?.trim().toLowerCase() : undefined

/**
 * `http`로 왔음이 분명한가. 브라우저의 화면이 아닌 프로그램의 요청에 쓴다. `Origin`이 없거나 앱의 것이라 `cameOverHttps`로는 모두 막힌다.
 * 모르는 것은 막지 않는다. 그 대신 프로그램이 서버의 공개 주소와 견준다(`@sillplate/auth/connect`).
 */
export const cameOverHttp = (request: AuthRequest, trusts: (address: string | undefined) => boolean): boolean =>
  !request.encrypted && forwardedProto(request, trusts) === 'http'

const SAFE_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS'])

/** 상태를 바꾸거나 연결을 여는 요청인가. WebSocket 업그레이드는 GET으로 오고 CORS가 없다. */
export function changesState(request: AuthRequest): boolean {
  return !SAFE_METHODS.has(request.method) || header(request, 'upgrade')?.toLowerCase() === 'websocket'
}

/**
 * 라우터가 같은 경로로 볼 수 있는 것을 하나로 맞춘다. 라우터의 설정에 따라 대소문자와 겹친 `/`를 무시하고, `%61`을 `a`로 읽는다.
 * 풀 수 없으면 null. 부르는 쪽은 막는다.
 */
export function normalizePath(path: string): string | null {
  try {
    return decodeURIComponent(path)
      .toLowerCase()
      .replace(/\/{2,}/g, '/')
  } catch {
    return null
  }
}

/** 이름이 정확히 같은 첫 쿠키. */
export function readCookie(request: AuthRequest, name: string): string | undefined {
  for (const part of (header(request, 'cookie') ?? '').split(';')) {
    const at = part.indexOf('=')
    if (at < 0 || part.slice(0, at).trim() !== name) continue
    const value = part.slice(at + 1).trim()
    try {
      return decodeURIComponent(value)
    } catch {
      return value
    }
  }
  return undefined
}

export const BROWSER_MARK_DAYS = 180

/**
 * 전에 로그인한 브라우저를 알아보는 서명한 표시. 로그인을 대신하지 않는다. 틀린 횟수를 그 브라우저의 것으로 따로 세어,
 * 남이 같은 주소에서 틀려도 주인이 막히지 않게 한다(ADR-0011 「틀린 비밀번호를 세는 법」).
 */
export function browserMarks(authSecret: string, now: () => number = Date.now) {
  const key = createHmac('sha256', authSecret).update('sillplate known browser').digest()
  const sign = (text: string) => createHmac('sha256', key).update(text).digest()
  return {
    create(userId: string): string {
      const text = `${userId}.${randomBytes(16).toString('base64url')}.${now() + BROWSER_MARK_DAYS * 86_400_000}`
      return `${text}.${sign(text).toString('base64url')}`
    },
    /** 이 사람의 것이고 만료되지 않았으면 브라우저마다 다른 이름을 돌려준다. */
    read(mark: string | undefined, userId: string): string | undefined {
      const [owner, browser, expires, signature, ...rest] = mark?.split('.') ?? []
      if (owner !== userId || !browser || !expires || !signature || rest.length > 0) return undefined
      const given = Buffer.from(signature, 'base64url')
      const expected = sign(`${owner}.${browser}.${expires}`)
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) return undefined
      return Number(expires) > now() ? browser : undefined
    },
  }
}
