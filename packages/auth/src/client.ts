import type { PublicAuthConfig, SessionUser, SignInPolicy } from './contract.ts'

/**
 * 첫 설정, 로그인, 복구 화면이 서버를 부르는 법(docs/guides/setup-contract.md). 브라우저에서 돈다.
 * 여기와 `react.ts`는 서버 쪽 파일을 import하지 않는다. 화면의 묶음에 DB와 비밀번호 코드가 들어간다(`test/bundle.test.ts`).
 */

export type AuthErrorKind =
  | 'offline'
  | 'setup_key_invalid'
  | 'setup_key_expired'
  | 'previous_token_invalid'
  | 'setup_completed'
  | 'recovery_key_invalid'
  | 'invalid_credentials'
  | 'unauthenticated'
  | 'validation_failed'
  | 'too_many_attempts'
  | 'https_required'
  | 'cross_origin'
  | 'unavailable'
  | 'unexpected'

/** `{minutes}`는 기다릴 시간이다. */
const MESSAGES: Record<AuthErrorKind, string> = {
  offline: '서버에 연결하지 못했습니다. 네트워크를 확인하세요.',
  setup_key_invalid: '설정 키가 올바르지 않습니다. 서버 로그에 마지막으로 나온 키를 입력하세요.',
  setup_key_expired: '설정 키가 만료되었습니다. 서버에서 새 키를 발급하세요.',
  previous_token_invalid: '관리자 토큰이 올바르지 않습니다. 서버 로그의 설정 키도 사용할 수 있습니다.',
  setup_completed: '이미 초기 설정을 마친 서버입니다. 로그인하세요.',
  recovery_key_invalid: '복구 키가 올바르지 않거나 만료되었습니다. 복구 링크는 한 번만 사용할 수 있습니다. 새 링크를 요청하세요.',
  invalid_credentials: '사용자 이름이나 비밀번호가 올바르지 않습니다.',
  unauthenticated: '로그인이 만료되었습니다. 다시 로그인하세요.',
  validation_failed: '입력한 내용을 확인하세요.',
  too_many_attempts: '시도 횟수를 초과했습니다. {minutes}분 뒤에 다시 시도하세요.',
  https_required: '암호화되지 않은 연결이라 거절했습니다. https 주소로 접속하세요.',
  cross_origin: '다른 주소에서 보낸 요청이라 거절했습니다. 서버의 공개 주소로 접속하세요.',
  unavailable: '서버가 응답하지 않습니다. 잠시 뒤에 다시 시도하세요.',
  unexpected: '요청을 처리하지 못했습니다. 다시 시도하세요.',
}

/** `message`는 사람에게 그대로 보인다. */
export class AuthError extends Error {
  readonly kind: AuthErrorKind
  /** 답을 받지 못했으면 null. */
  readonly status: number | null
  /** 칸마다의 오류. 이름은 요청의 필드(`username`, `newPassword`, `options.publicRead`)다. */
  readonly fields: Readonly<Record<string, string>>
  /** 서버 로그에서 찾을 때 쓴다. */
  readonly requestId: string | null

  constructor(
    kind: AuthErrorKind,
    message: string,
    more: { status?: number; fields?: Record<string, string>; requestId?: string; cause?: unknown } = {},
  ) {
    super(message, { cause: more.cause })
    this.name = 'AuthError'
    this.kind = kind
    this.status = more.status ?? null
    this.fields = more.fields ?? {}
    this.requestId = more.requestId ?? null
  }
}

/** 첫 설정을 할 수 있는 사람이라는 증거. 로그의 설정 키, 또는 옮겨 온 서버의 옛 관리자 토큰이다. */
export type SetupProof = { key: string } | { previousToken: string }

export type SetupInput = {
  organizationName?: string
  signInPolicy?: SignInPolicy
  username?: string
  password: string
  /** 서비스가 더한 답. */
  options?: unknown
}

/** 화면이 보는 설정. */
export type AuthPageConfig = PublicAuthConfig['auth'] & { publicUrl: string | null }

export type AuthClient = {
  config(): Promise<AuthPageConfig>
  checkSetup(proof: SetupProof): Promise<void>
  finishSetup(proof: SetupProof, input: SetupInput): Promise<SessionUser>
  signIn(input: { login?: string; password: string }): Promise<SessionUser>
  signOut(): Promise<void>
  /** 로그인하지 않았으면 null. */
  session(): Promise<SessionUser | null>
  changePassword(input: { currentPassword: string; newPassword: string }): Promise<void>
  checkRecovery(key: string): Promise<{ username: string }>
  recover(key: string, password: string): Promise<void>
}

export type AuthClientOptions = {
  fetch?: typeof fetch
  /** 기본 문구를 바꾼다. 다른 언어나 말끝을 쓰는 앱이 준다. */
  messages?: Partial<Record<AuthErrorKind, string>>
}

/** 서버의 `reason`과 이름이 같은 것. */
const REASONS: ReadonlySet<string> = new Set<AuthErrorKind>([
  'setup_key_invalid',
  'setup_key_expired',
  'setup_completed',
  'recovery_key_invalid',
  'invalid_credentials',
  'too_many_attempts',
  'https_required',
  'cross_origin',
])

type Problem = { code?: unknown; reason?: unknown; requestId?: unknown; errors?: unknown }

function kindOf(status: number, { code, reason }: Problem): AuthErrorKind {
  if (typeof reason === 'string' && REASONS.has(reason)) return reason as AuthErrorKind
  if (code === 'validation_failed') return 'validation_failed'
  if (status === 401) return 'unauthenticated'
  if (status === 429) return 'too_many_attempts'
  return status === 502 || status === 503 || status === 504 ? 'unavailable' : 'unexpected'
}

export function createAuthClient(opts: AuthClientOptions = {}): AuthClient {
  const messages = { ...MESSAGES, ...opts.messages }
  // 부를 때 읽는다. 시험이 전역 fetch를 바꿔 끼울 수 있다.
  const send: typeof fetch = (input, init) => (opts.fetch ?? fetch)(input, init)

  const problemOf = (status: number, body: Problem, retryAfter: string | null): AuthError => {
    const kind = kindOf(status, body)
    const fields: Record<string, string> = {}
    for (const field of Array.isArray(body.errors) ? body.errors : []) {
      const { path, userMessage } = field as { path?: unknown; userMessage?: unknown }
      if (typeof path === 'string') fields[path] ??= typeof userMessage === 'string' ? userMessage : messages.validation_failed
    }
    const minutes = Math.max(1, Math.ceil(Number(retryAfter ?? 60) / 60) || 1)
    return new AuthError(kind, messages[kind].replace('{minutes}', String(minutes)), {
      status,
      fields,
      requestId: typeof body.requestId === 'string' ? body.requestId : undefined,
    })
  }

  async function call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
    let response: Response
    let text: string
    try {
      response = await send(path, {
        method,
        credentials: 'same-origin',
        cache: 'no-store',
        ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      })
      text = await response.text()
    } catch (e) {
      throw new AuthError('offline', messages.offline, { cause: e })
    }
    let parsed: unknown
    try {
      parsed = text === '' ? undefined : JSON.parse(text)
    } catch {
      // 프록시가 낸 HTML 같은 것이다. 성공이면 아래에서 거른다.
    }
    if (!response.ok) throw problemOf(response.status, (parsed ?? {}) as Problem, response.headers.get('retry-after'))
    if (text !== '' && parsed === undefined) throw new AuthError('unexpected', messages.unexpected, { status: response.status })
    return parsed
  }

  const signedIn = (body: unknown): SessionUser => {
    const { status, user } = (body ?? {}) as { status?: unknown; user?: SessionUser }
    // 비밀번호가 맞아도 아직 로그인된 것이 아닐 수 있다(2차 인증).
    if (status !== 'signed_in' || !user) throw new AuthError('unexpected', messages.unexpected)
    return user
  }

  /** 서버는 무엇이 틀렸는지 가르지 않고 `setup_key_invalid`로 답한다. 사람에게는 넣은 것의 이름으로 알린다. */
  async function withProof<T>(proof: SetupProof, work: () => Promise<T>): Promise<T> {
    try {
      return await work()
    } catch (e) {
      if ('previousToken' in proof && e instanceof AuthError && e.kind === 'setup_key_invalid') {
        throw new AuthError('previous_token_invalid', messages.previous_token_invalid, { status: 401 })
      }
      throw e
    }
  }

  return {
    async config() {
      const { publicUrl, auth } = ((await call('GET', '/api/config')) ?? {}) as Partial<PublicAuthConfig> & { publicUrl?: unknown }
      if (!auth) throw new AuthError('unexpected', messages.unexpected)
      return { ...auth, publicUrl: typeof publicUrl === 'string' ? publicUrl : null }
    },
    checkSetup: (proof) => withProof(proof, async () => void (await call('POST', '/api/auth/setup/check', proof))),
    finishSetup: (proof, input) => withProof(proof, async () => signedIn(await call('POST', '/api/auth/setup', { ...input, ...proof }))),
    signIn: async (input) => signedIn(await call('POST', '/api/auth/sign-in', input)),
    signOut: async () => void (await call('POST', '/api/auth/sign-out')),
    async session() {
      try {
        return ((await call('GET', '/api/auth/session')) as { user: SessionUser }).user
      } catch (e) {
        if (e instanceof AuthError && e.status === 401) return null
        throw e
      }
    },
    changePassword: async (input) => void (await call('POST', '/api/auth/change-password', input)),
    checkRecovery: async (key) => (await call('POST', '/api/auth/recover/check', { key })) as { username: string },
    recover: async (key, password) => void (await call('POST', '/api/auth/recover', { key, password })),
  }
}

/**
 * 비밀값을 `http`로 보내게 될 화면이면 옮길 주소. 아니면 null. 키는 `#` 뒤에 있으므로 함께 옮긴다.
 * 공개 주소에 경로를 끼워 넣는다. 둘을 이어 풀면 `//`로 시작하는 경로가 다른 사이트의 주소가 된다.
 */
export function httpsAddress(publicUrl: string | null, page: Pick<Location, 'protocol' | 'pathname' | 'search' | 'hash'>): string | null {
  if (page.protocol !== 'http:' || !publicUrl?.startsWith('https:')) return null
  const target = new URL(publicUrl)
  target.pathname = page.pathname
  target.search = page.search
  target.hash = page.hash
  return target.href
}

/** 설정 키와 복구 키의 꼴인가. 20글자이고 공백과 `-`는 세지 않는다. */
export const looksLikeKey = (text: string): boolean => /^[0-9a-z]{20}$/i.test(text.replace(/[\s-]/g, ''))
