import type {
  ConnectApproval,
  ConnectReview,
  PublicAuthConfig,
  SecurityOverview,
  SessionUser,
  SignedIn,
  SignInPolicy,
  SignInResult,
} from './contract.ts'
import { browserCredentials, createPasskey, toText, usePasskey } from './webauthn.ts'
import type { CreationOptions, Credentials, RequestOptions } from './webauthn.ts'

/**
 * 첫 설정, 로그인, 복구, 계정 보안 화면이 서버를 부르는 법(docs/guides/setup-contract.md). 브라우저에서 돈다.
 * 여기와 `connect-screen.ts`, `react.ts`는 서버 쪽 파일을 import하지 않는다. 화면의 묶음에 DB와 비밀번호 코드가 들어간다(`test/bundle.test.ts`).
 */

export type AuthErrorKind =
  | 'offline'
  | 'setup_key_invalid'
  | 'setup_key_expired'
  | 'previous_token_invalid'
  | 'setup_completed'
  | 'recovery_key_invalid'
  | 'invalid_credentials'
  | 'second_factor_invalid'
  | 'sign_in_expired'
  | 'passkey_invalid'
  | 'passkey_cancelled'
  | 'passkey_unavailable'
  | 'passkey_taken'
  | 'setup_expired'
  | 'confirmation_required'
  | 'last_second_factor'
  | 'unauthenticated'
  | 'validation_failed'
  | 'too_many_attempts'
  | 'https_required'
  | 'cross_origin'
  | 'unavailable'
  | 'unexpected'

/** `appSignIn`을 켠 서비스에만 온다. `AuthErrorKind`에 더하지 않는다. 그 종류를 모두 세어 둔 서비스의 타입 검사가 떨어진다. */
export type AppSignInErrorKind = 'app_sign_in_expired' | 'app_code_invalid' | 'app_code_exhausted'

/** `connect`를 켠 서비스의 승인 화면에만 온다. 따로 둔 까닭은 `AppSignInErrorKind`와 같다. */
export type ConnectScreenErrorKind = 'connect_expired' | 'connect_code_exhausted' | 'account_changed'

type Kind = AuthErrorKind | AppSignInErrorKind | ConnectScreenErrorKind

/** `{minutes}`는 기다릴 시간이다. */
const MESSAGES: Record<Kind, string> = {
  offline: '서버에 연결하지 못했습니다. 네트워크를 확인하세요.',
  setup_key_invalid: '설정 키가 올바르지 않습니다. 서버 로그에 마지막으로 나온 키를 입력하세요.',
  setup_key_expired: '설정 키가 만료되었습니다. 서버에서 새 키를 발급하세요.',
  previous_token_invalid: '관리자 토큰이 올바르지 않습니다. 서버 로그의 설정 키도 사용할 수 있습니다.',
  setup_completed: '이미 초기 설정을 마친 서버입니다. 로그인하세요.',
  recovery_key_invalid: '복구 키가 올바르지 않거나 만료되었습니다. 복구 링크는 한 번만 사용할 수 있습니다. 새 링크를 요청하세요.',
  invalid_credentials: '사용자 이름이나 비밀번호가 올바르지 않습니다.',
  second_factor_invalid: '코드가 올바르지 않거나 이미 사용한 코드입니다.',
  sign_in_expired: '로그인을 마칠 시간이 지났습니다. 비밀번호를 다시 입력하세요.',
  passkey_invalid: '이 서버에서 사용할 수 없는 패스키입니다. 다른 방법으로 로그인하세요.',
  passkey_cancelled: '패스키 확인을 마치지 못했습니다. 다시 시도하세요.',
  passkey_unavailable: '이 브라우저나 주소에서는 패스키를 사용할 수 없습니다. 서버의 공개 주소로 접속했는지 확인하세요.',
  passkey_taken: '이미 등록한 패스키입니다.',
  setup_expired: '등록할 시간이 지났습니다. 처음부터 다시 등록하세요.',
  confirmation_required: '계속하려면 본인 확인이 필요합니다.',
  last_second_factor: '이 서버는 2단계 인증이 필수입니다. 다른 방법을 먼저 등록하세요.',
  app_sign_in_expired: '시간이 지나 만료되었습니다. 다시 시작하세요.',
  app_code_invalid: '숫자가 올바르지 않습니다. 브라우저에 나온 숫자를 확인하세요.',
  app_code_exhausted: '숫자를 다섯 번 잘못 입력했습니다. 다시 시작하세요.',
  connect_expired: '승인할 수 있는 시간이 지났거나 이미 사용한 링크입니다. 다시 시작하세요.',
  connect_code_exhausted: '숫자를 다섯 번 잘못 입력했습니다. 다시 시작하세요.',
  account_changed: '이 브라우저의 계정이 변경되었습니다. 계정을 확인하고 다시 승인하세요.',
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
  readonly kind: AuthErrorKind | AppSignInErrorKind | ConnectScreenErrorKind
  /** 답을 받지 못했으면 null. */
  readonly status: number | null
  /** 서버가 준 까닭. `kind`에 없는 것(`account_blocked`, 서비스가 던진 것)을 가를 때 쓴다. */
  readonly reason: string | null
  /** 칸마다의 오류. 이름은 요청의 필드(`username`, `newPassword`, `options.publicRead`)다. */
  readonly fields: Readonly<Record<string, string>>
  /** 서버 로그에서 찾을 때 쓴다. */
  readonly requestId: string | null

  constructor(
    kind: AuthErrorKind | AppSignInErrorKind | ConnectScreenErrorKind,
    message: string,
    more: { status?: number; reason?: string; fields?: Record<string, string>; requestId?: string; cause?: unknown } = {},
  ) {
    super(message, { cause: more.cause })
    this.name = 'AuthError'
    this.kind = kind
    this.status = more.status ?? null
    this.reason = more.reason ?? null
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
  /** `signed_in`이 아니면 아직 로그인하지 않았다. 2단계 인증을 마저 마친다. */
  finishSetup(proof: SetupProof, input: SetupInput): Promise<SignInResult>
  signIn(input: { login?: string; password: string }): Promise<SignInResult>
  /** 비밀번호를 맞힌 뒤의 둘째 단계. 누구인지는 서버가 쿠키로 안다. */
  secondStep(proof: CodeProof): Promise<SignedIn>
  /** 비밀번호 없이도, 둘째 단계에서도 된다. **버튼을 누른 처리 안에서 바로 부른다.** 늦으면 브라우저가 창을 열지 않는다. */
  signInWithPasskey(): Promise<SignedIn>
  /** 이 브라우저와 주소에서 패스키를 쓸 수 있는가. */
  supportsPasskeys(): boolean
  signOut(): Promise<void>
  /** 로그인하지 않았으면 null. */
  session(): Promise<SessionUser | null>
  changePassword(input: { currentPassword: string; newPassword: string }): Promise<void>
  /** `resetsSecondFactor`면 비밀번호를 정할 때 인증 앱, 복구 코드, 패스키가 모두 지워진다. */
  checkRecovery(key: string): Promise<{ username: string; resetsSecondFactor: boolean }>
  recover(key: string, password: string): Promise<void>

  /** 로그인한 사람의 보안 설정. */
  security(): Promise<SecurityOverview>
  /** 아래의 바꾸는 것들이 `confirmation_required`로 실패했을 때 본인임을 확인한다. 10분 동안 통한다. */
  confirm(proof: { password: string; code?: string; recoveryCode?: string }): Promise<void>
  confirmWithPasskey(): Promise<void>
  /** 인증 앱에 넣을 키. `uri`는 QR 코드로 그릴 글자다. */
  startTotp(): Promise<TotpSetup>
  addTotp(input: { state: string; code: string }): Promise<SignedIn>
  removeTotp(): Promise<void>
  /** `name`은 목록에 보일 이름이다. */
  addPasskey(name: string): Promise<SignedIn>
  removePasskey(id: string): Promise<void>
  /** 새로 발급한다. 앞의 것은 모두 못 쓰게 된다. */
  newRecoveryCodes(): Promise<string[]>

  /** 패스키를 쓸 수 없는 앱이 부른다. 서버가 `appSignIn`을 켰을 때만 있다. */
  startAppSignIn(): Promise<AppSignInRequest>
  /** 앱이 연 브라우저가 부른다. 이 요청으로 앞에 받은 숫자가 있으면 그 순간 못 쓰게 된다. */
  openAppSignIn(request: string): Promise<AppApprovalRequest>

  /** CLI나 앱의 연결을 승인하는 화면이 부른다. 서버가 `connect`를 켰을 때만 있다. 화면은 `useConnect`를 쓴다. */
  reviewConnect(request: string): Promise<ConnectReview>
  /** `userId`는 화면에 보인 계정이다. 지금 로그인한 사람과 다르면 `account_changed`로 거절된다. */
  approveConnect(request: string, userId: string): Promise<ConnectApproval>
  denyConnect(request: string): Promise<{ tag: string; returnTo: string | null }>

  /** 화면이 스스로 알아낸 일(시간이 지남)을 서버의 것과 같은 글로 알린다. */
  errorFor(kind: AuthErrorKind | AppSignInErrorKind | ConnectScreenErrorKind): AuthError
}

/** 앱이 시작한 로그인 하나. 앱의 비밀값은 `finish` 안에만 있고 꺼낼 수 없다. 화면을 닫으면 사라지고 그 요청도 끝난다. */
export type AppSignInRequest = {
  /** 브라우저로 넘길 글자. 주소의 `#` 뒤에 둔다. 이것만으로는 아무것도 열리지 않는다. */
  request: string
  /** 앱으로 돌아온 링크가 이 요청의 것인지 견준다. */
  tag: string
  /** 남은 시간(초). */
  expiresIn: number
  /** 브라우저에 나온 숫자로 로그인한다. 다섯 번 틀리면 요청이 끝난다. */
  finish(code: string): Promise<SignedIn>
}

/** 브라우저에서 연 그 요청. */
export type AppApprovalRequest = {
  expiresIn: number
  /** 이 요청을 위한 패스키 서명을 새로 받는다. 한 번만 부를 수 있다. **버튼을 누른 처리 안에서 바로 부른다.** */
  approve(): Promise<AppApproval>
}

/** 로그인시킬 사람과, 앱으로 나를 숫자. 이 브라우저는 로그인되지 않는다. */
export type AppApproval = { code: string; tag: string; user: SessionUser; expiresIn: number }

/** 인증 앱의 코드, 또는 복구 코드. */
export type CodeProof = { code: string } | { recoveryCode: string }
export type TotpSetup = { secret: string; uri: string; state: string; expiresAt: string }

export type AuthClientOptions = {
  fetch?: typeof fetch
  /** 기본 문구를 바꾼다. 다른 언어나 말끝을 쓰는 앱이 준다. */
  messages?: Partial<Record<AuthErrorKind | AppSignInErrorKind | ConnectScreenErrorKind, string>>
  /** 기본은 `navigator.credentials`. */
  credentials?: Credentials
}

/** 서버의 `reason`과 이름이 같은 것. */
const REASONS: ReadonlySet<string> = new Set<Kind>([
  'setup_key_invalid',
  'setup_key_expired',
  'setup_completed',
  'recovery_key_invalid',
  'invalid_credentials',
  'second_factor_invalid',
  'sign_in_expired',
  'passkey_invalid',
  'passkey_taken',
  'setup_expired',
  'confirmation_required',
  'last_second_factor',
  'app_sign_in_expired',
  'app_code_invalid',
  'app_code_exhausted',
  'connect_expired',
  'connect_code_exhausted',
  'account_changed',
  'too_many_attempts',
  'https_required',
  'cross_origin',
])

/** 브라우저의 창이 낸 오류의 이름. 여기 없는 것은 코드의 잘못이라 그대로 던진다. */
const PROMPT_ERRORS: Record<string, AuthErrorKind | undefined> = {
  // 사람이 닫았거나, 시간이 지났거나, 이 기기에 맞는 패스키가 없다. 브라우저는 이 셋을 가르쳐 주지 않는다.
  NotAllowedError: 'passkey_cancelled',
  AbortError: 'passkey_cancelled',
  InvalidStateError: 'passkey_taken',
  SecurityError: 'passkey_unavailable',
  NotSupportedError: 'passkey_unavailable',
}

type Problem = { code?: unknown; reason?: unknown; userMessage?: unknown; requestId?: unknown; errors?: unknown }

function kindOf(status: number, { code, reason }: Problem): Kind {
  if (typeof reason === 'string' && REASONS.has(reason)) return reason as Kind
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
    const reason = typeof body.reason === 'string' ? body.reason : undefined
    // 여기서 모르는 까닭에 서버가 글을 붙여 보냈으면 그것이 가장 정확하다(막힌 계정, 서비스가 던진 것).
    const given = kind === 'unexpected' && reason !== undefined && typeof body.userMessage === 'string' ? body.userMessage : undefined
    return new AuthError(kind, given ?? messages[kind].replace('{minutes}', String(minutes)), {
      status,
      reason,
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

  /** 서버가 `signed_in`이라고 하지 않으면 로그인한 것으로 보지 않는다. */
  const signInResult = (body: unknown): SignInResult => {
    const result = (body ?? {}) as Partial<SignedIn> & { methods?: unknown }
    const more = body as SignInResult
    if (more?.status === 'signed_in' && result.user) return more
    const unfinished = more?.status === 'second_factor_required' || more?.status === 'second_factor_setup_required'
    if (unfinished && Array.isArray(result.methods)) return more
    throw new AuthError('unexpected', messages.unexpected)
  }

  const signedIn = (body: unknown): SignedIn => {
    const result = signInResult(body)
    if (result.status !== 'signed_in') throw new AuthError('unexpected', messages.unexpected)
    return result
  }

  const errorFor = (kind: Kind, cause?: unknown) => new AuthError(kind, messages[kind], { cause })
  const credentialsOf = () => opts.credentials ?? browserCredentials()
  type Prompt<O> = (credentials: Credentials, options: O) => Promise<object>
  /** 브라우저의 창을 띄우고, 서버에 보낼 것을 돌려준다. */
  async function promptWith<O>({ options, state }: { options: O; state: string }, prompt: Prompt<O>) {
    const credentials = credentialsOf()
    if (!credentials) throw errorFor('passkey_unavailable')
    try {
      return { state, response: await prompt(credentials, options) }
    } catch (e) {
      const kind = PROMPT_ERRORS[(e as { name?: string } | null)?.name ?? '']
      throw kind ? errorFor(kind, e) : e
    }
  }
  /** 서버에서 옵션을 받아 창을 띄운다. */
  async function askBrowser<O>(path: string, prompt: Prompt<O>) {
    if (!credentialsOf()) throw errorFor('passkey_unavailable')
    return promptWith((await call('POST', path)) as { options: O; state: string }, prompt)
  }
  const passkeyProof = () => askBrowser<RequestOptions>('/api/auth/passkeys/sign-in/options', usePasskey)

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
    finishSetup: (proof, input) =>
      withProof(proof, async () => signInResult(await call('POST', '/api/auth/setup', { ...input, ...proof }))),
    signIn: async (input) => signInResult(await call('POST', '/api/auth/sign-in', input)),
    secondStep: async (proof) => signedIn(await call('POST', '/api/auth/sign-in/second-factor', proof)),
    supportsPasskeys: () => credentialsOf() !== null,
    signInWithPasskey: async () => signedIn(await call('POST', '/api/auth/passkeys/sign-in', await passkeyProof())),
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
    checkRecovery: async (key) =>
      (await call('POST', '/api/auth/recover/check', { key })) as { username: string; resetsSecondFactor: boolean },
    recover: async (key, password) => void (await call('POST', '/api/auth/recover', { key, password })),

    security: async () => (await call('GET', '/api/auth/security')) as SecurityOverview,
    confirm: async (proof) => void (await call('POST', '/api/auth/confirm', proof)),
    confirmWithPasskey: async () => void (await call('POST', '/api/auth/confirm', { passkey: await passkeyProof() })),
    startTotp: async () => (await call('POST', '/api/auth/totp/setup')) as TotpSetup,
    addTotp: async (input) => signedIn(await call('POST', '/api/auth/totp', input)),
    removeTotp: async () => void (await call('POST', '/api/auth/totp/remove')),
    async addPasskey(name) {
      const made = await askBrowser<CreationOptions>('/api/auth/passkeys/options', createPasskey)
      return signedIn(await call('POST', '/api/auth/passkeys', { ...made, name }))
    },
    removePasskey: async (id) => void (await call('POST', '/api/auth/passkeys/remove', { id })),
    newRecoveryCodes: async () => ((await call('POST', '/api/auth/recovery-codes')) as { recoveryCodes: string[] }).recoveryCodes,

    async startAppSignIn() {
      // 암호화되지 않은 주소의 화면에는 없다. 패스키도 그런 주소에서는 쓸 수 없다.
      if (!crypto.subtle) throw errorFor('passkey_unavailable')
      const verifier = toText(crypto.getRandomValues(new Uint8Array(32)).buffer)
      const verifierHash = toText(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))
      const made = (await call('POST', '/api/auth/app-sign-in/start', { verifierHash })) as Omit<AppSignInRequest, 'finish'>
      const { request } = made
      return { ...made, finish: async (code) => signedIn(await call('POST', '/api/auth/app-sign-in/finish', { request, verifier, code })) }
    },
    async openAppSignIn(request) {
      type Asked = { options: RequestOptions; state: string; expiresIn: number }
      const { expiresIn, ...asked } = (await call('POST', '/api/auth/app-sign-in/options', { request })) as Asked
      return {
        expiresIn,
        approve: async () =>
          (await call('POST', '/api/auth/app-sign-in/approve', { request, ...(await promptWith(asked, usePasskey)) })) as AppApproval,
      }
    },
    reviewConnect: async (request) => (await call('POST', '/api/auth/connect/review', { request })) as ConnectReview,
    approveConnect: async (request, userId) => (await call('POST', '/api/auth/connect/approve', { request, userId })) as ConnectApproval,
    denyConnect: async (request) => (await call('POST', '/api/auth/connect/deny', { request })) as { tag: string; returnTo: string | null },
    errorFor: (kind) => errorFor(kind),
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
