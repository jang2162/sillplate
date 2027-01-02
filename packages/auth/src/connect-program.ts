import type { SessionUser } from './contract.ts'

/**
 * CLI와 앱이 브라우저의 승인을 받아 연결하는 쪽(ADR-0015). `fetch`와 Web Crypto만 쓴다. Node, 브라우저, 앱의 웹뷰에서 모두 돈다.
 * 아무것도 import하지 않으므로 CLI에는 묶어 넣는다. 이 패키지를 CLI의 의존성으로 두면 서버의 것까지 설치된다.
 */

export type ConnectErrorKind =
  /** 서버에 닿지 못했다. */
  | 'offline'
  /** 이 길이 없는 서버다(옛 버전). 비밀번호로 연결하던 길로 간다. */
  | 'unsupported'
  /** 서버의 공개 주소는 https인데 http로 부르고 있다. 토큰이 암호화되지 않은 채 온다. */
  | 'plain_http'
  /** 시간이 지났거나, 거부했거나, 이미 썼다. 처음부터 다시 한다. */
  | 'connect_expired'
  /** 숫자를 다시 묻는다. */
  | 'connect_code_invalid'
  /** 다섯 번 틀렸다. 처음부터 다시 한다. */
  | 'connect_code_exhausted'
  /** 서비스나 서버가 거절했다. `reason`과 `userMessage`를 본다. */
  | 'refused'
  | 'unavailable'

const KNOWN: readonly string[] = ['connect_expired', 'connect_code_invalid', 'connect_code_exhausted'] satisfies ConnectErrorKind[]

/** `message`는 개발자가 읽는 글이다. 사람에게 보일 글은 프로그램이 `kind`로 정하고, `userMessage`가 있으면 그것을 쓴다. */
export class ConnectError extends Error {
  readonly kind: ConnectErrorKind
  /** 답을 받지 못했으면 null. */
  readonly status: number | null
  readonly reason: string | null
  /** 서버가 사람에게 보이라고 준 글. */
  readonly userMessage: string | null

  constructor(
    kind: ConnectErrorKind,
    more: { status?: number; reason?: string | null; userMessage?: string | null; detail?: string; cause?: unknown } = {},
  ) {
    super(more.detail ? `${kind}: ${more.detail}` : kind, { cause: more.cause })
    this.name = 'ConnectError'
    this.kind = kind
    this.status = more.status ?? null
    this.reason = more.reason ?? null
    this.userMessage = more.userMessage ?? null
  }
}

export type ConnectInput = {
  /** 서버의 주소. 뒤에 `/api/auth/connect/start`를 붙인다. */
  server: string
  /** 승인 화면에 보일 이 기기의 이름. 서버가 40글자로 자른다. */
  name: string
  /** 서비스의 `connect.data`가 받는 것. 기본값과 같으면 뺀다. 여는 주소가 짧아진다. */
  data?: unknown
  /** 브라우저가 숫자를 저절로 나를 곳(`openWayBack().address`). 없으면 사람이 숫자를 옮겨 적는다. */
  returnTo?: string
  fetch?: typeof fetch
}

export type Connect<Result = unknown> = {
  /** 브라우저에서 열 주소. */
  url: string
  /** 승인 화면에도 나오는 코드. 터미널에 보여 눈으로 견주게 한다. `returnTo`를 줬을 때만 있다. */
  code: string | null
  /** 브라우저가 숫자를 나를 때 함께 오는 표시. */
  tag: string
  /** 승인할 수 있는 초. 그 뒤 5분까지 숫자를 낼 수 있다. */
  expiresIn: number
  /** 숫자를 내고 서비스가 만든 것(토큰)을 받는다. `connect_code_invalid`면 숫자를 다시 묻는다. 띄어 쓴 숫자도 받는다. */
  finish(code: string): Promise<{ user: SessionUser; result: Result }>
}

const text = (bytes: ArrayBuffer): string =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')

const isWeb = (url: unknown): url is string => typeof url === 'string' && URL.canParse(url) && /^https?:$/.test(new URL(url).protocol)

type Problem = { reason?: string; userMessage?: string; detail?: string }

/** 요청을 만든다. 비밀값은 여기서 만들어 `finish`만 안다. 저장하거나 출력하지 않는다. */
export async function startConnect<Result = unknown>(input: ConnectInput): Promise<Connect<Result>> {
  const { name, data, returnTo } = input
  const server = input.server.replace(/\/+$/, '')

  async function call(path: 'start' | 'finish', body: unknown): Promise<Record<string, unknown>> {
    const init = {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      credentials: 'omit' as const,
    }
    let response: Response
    let answer: unknown
    try {
      response = await (input.fetch ?? fetch)(`${server}/api/auth/connect/${path}`, init)
      answer = await response.json().catch(() => null)
    } catch (cause) {
      throw new ConnectError('offline', { cause })
    }
    const { status } = response
    // 이 서버는 `start`에 401을 주지 않는다. 옛 서버는 모르는 주소에 404나 401, 또는 화면을 준다.
    const unknown = path === 'start' && [401, 404, 405].includes(status)
    if (response.ok && answer !== null && typeof answer === 'object') return answer as Record<string, unknown>
    if (unknown || response.ok) throw new ConnectError('unsupported', { status })
    const { reason = null, userMessage = null, detail } = (answer ?? {}) as Problem
    const kind = reason !== null && KNOWN.includes(reason) ? (reason as ConnectErrorKind) : status >= 500 ? 'unavailable' : 'refused'
    throw new ConnectError(kind, { status, reason, userMessage, detail })
  }

  const verifier = text(crypto.getRandomValues(new Uint8Array(32)).buffer)
  const verifierHash = text(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))
  const { request, url, tag, code, expiresIn } = await call('start', { verifierHash, name, data, returnTo })
  // 브라우저에 넘길 주소다. 웹 주소가 아니면 열지 않는다.
  if (typeof request !== 'string' || typeof tag !== 'string' || !isWeb(url)) throw new ConnectError('unsupported')
  if (url.startsWith('https:') && !server.startsWith('https:')) throw new ConnectError('plain_http', { detail: new URL(url).origin })

  return {
    url,
    code: typeof code === 'string' ? code : null,
    tag,
    expiresIn: Number(expiresIn),
    finish: async (number) => (await call('finish', { request, verifier, code: number })) as { user: SessionUser; result: Result },
  }
}
