import { DEFAULT_ORG_ID } from '@sillplate/config'
import { enterTenantClient, getDbMode } from '@sillplate/db'
import { clientAddress, problems, trustsProxy } from '@sillplate/http'
import type { HttpProblem } from '@sillplate/http'
import type pg from 'pg'
import { z } from 'zod'
import { CommandError } from './command-error.ts'
import type { PublicAuthConfig, SecondFactorMethod, SessionUser, SignInPolicy } from './contract.ts'
import { createEngine, realEmail } from './engine.ts'
import type { StoredSession } from './engine.ts'
import { createKey, hashKey, sameHash } from './key.ts'
import { isPrivateAddress, KeyLimiter, LoginLimiter } from './limits.ts'
import { normalizeUsername, passwordProblem, usernameProblem } from './policy.ts'
import { assertValid, NO_STORE, parse, text, tooMany, unauthenticated, zodErrors } from './problem.ts'
import {
  BROWSER_MARK_DAYS,
  browserMarks,
  cameOverHttps,
  changesState,
  fromAnotherOrigin,
  header,
  normalizePath,
  readCookie,
} from './request.ts'
import type { AuthRequest } from './request.ts'
import { createSecondFactor, REQUIRED } from './second-factor.ts'
import type { Proof } from './second-factor.ts'
import * as store from './store.ts'
import type { PasswordFormat, SecondFactorOptions, Session, WithCookies } from './types.ts'

export type SetupAnswer<Options = unknown> = { orgId: string; userId: string; options: Options }

/** 옛 로그인에서 옮겨 오는 동안(첫째 릴리스)만 준다(ADR-0011 「이미 쓰는 서버를 옮기는 법」). */
export type PreviousLogin = {
  /** 옛 꼴의 비밀번호. 주면 새로 정하는 비밀번호도 이 꼴로 만든다. 앞 버전으로 되돌렸을 때 읽을 수 있어야 한다. */
  password?: PasswordFormat
  /** 비밀번호가 바뀔 때 같은 트랜잭션에서 옛 표에도 쓴다. */
  savePassword?(client: pg.ClientBase, change: { userId: string; hash: string }): Promise<unknown>
  sessions?: {
    /** 옛 쿠키의 주인. 없거나 만료됐으면 null. */
    find(request: AuthRequest): Promise<string | null>
    /** 로그아웃한 옛 세션을 지운다. 옛 쿠키를 비울 `Set-Cookie`를 돌려준다. 지우지 않으면 다음 요청이 옛 쿠키로 다시 로그인한다. */
    revoke(request: AuthRequest): Promise<string[]>
    /** 비밀번호가 바뀐 사람의 옛 세션을 모두 지운다. */
    revokeAll(client: pg.ClientBase, userId: string): Promise<unknown>
  }
}

export type AuthEvent = {
  action:
    | 'auth.setup_completed'
    | 'auth.account_created'
    | 'auth.admin_granted'
    | 'auth.login_succeeded'
    | 'auth.login_failed'
    | 'auth.logged_out'
    | 'auth.password_changed'
    | 'auth.recovery_link_created'
    | 'auth.account_recovered'
    /** 비밀번호가 맞았다. 이 뒤에 로그인이 이어지지 않으면 비밀번호가 새어 나간 것일 수 있다. */
    | 'auth.mfa_requested'
    | 'auth.mfa_failed'
    | 'auth.mfa_enrolled'
    | 'auth.mfa_removed'
    | 'auth.passkey_added'
    | 'auth.passkey_removed'
    | 'auth.recovery_codes_replaced'
    /** 명령으로 바꿨다. `user`는 null이다. */
    | 'auth.sign_in_policy_changed'
  outcome: 'success' | 'failure' | 'denied'
  /** 계정을 모르면 null이다. 로그인 칸에 비밀번호를 친 것일 수 있어 친 글자는 싣지 않는다. */
  user: { id: string; username: string } | null
  /** 로그인(`login_succeeded`, `login_failed`)이 무엇으로 끝났는지. */
  method?: 'password' | SecondFactorMethod
  /** `account_recovered`에서 2단계 인증까지 지웠는지. */
  secondFactorReset?: boolean
  /** `sign_in_policy_changed`에서. */
  signInPolicy?: { before: SignInPolicy; after: SignInPolicy }
  address?: string
  userAgent?: string
}

export type AuthOptions<S extends z.ZodType = z.ZodType> = {
  pool: pg.Pool
  config: { PUBLIC_URL: string; DEPLOYMENT_MODE: 'selfhost' | 'cloud'; AUTH_SECRET: string; TRUST_PROXY?: string }
  /**
   * `name`은 로그의 글, 쿠키의 이름, 비밀번호 검사에 쓴다. 바꾸면 모두 다시 로그인한다.
   * `command`는 안내에 보일 명령의 앞부분이다. 예: `docker compose exec mintage mintage-server`.
   */
  service: { name: string; command: string }
  /** 기간은 옛 로그인이 쓰던 값을 그대로 준다. 기본은 30일, 하루에 한 번 늘린다. */
  session?: { days?: number; refreshAfterHours?: number }
  /** 혼자 쓰는 서비스. 조직 이름과 사용자 이름을 묻지 않고 계정이 하나뿐이다. */
  singleAccount?: boolean
  setup?: {
    /** 첫 설정에서 함께 묻는 것. 모두 기본값이 있어야 하고, 기본값은 닫힌 쪽이어야 한다. CLI로 만들면 기본값을 쓴다. */
    options?: S
    /** 계정과 조직을 만든 트랜잭션에서, 그 조직으로 좁힌 채(`withTenant`와 같다) 불린다. 던지면 첫 설정이 없던 일이 된다. */
    save?(client: pg.ClientBase, answer: SetupAnswer<z.output<S>>): Promise<unknown>
    /** 옮겨 온 서버(`adoptInstance`)에서 키 대신 받을 옛 관리자 토큰을 확인한다. */
    verifyPreviousToken?(token: string): Promise<boolean>
  }
  previous?: PreviousLogin
  /**
   * 2단계 인증과 패스키를 등록하게 한다. **등록, 코드 입력, 복구 코드 화면을 만든 뒤에 주세요.** 주면 첫 설정에 「비밀번호와 2단계 인증」이 나온다.
   * 빼도 이미 등록한 사람에게는 계속 묻는다.
   */
  secondFactor?: SecondFactorOptions
  /** 감사 기록에 남길 일. 커밋한 뒤 부른다. 비밀값은 들어 있지 않다. */
  onEvent?(event: AuthEvent): unknown
  /** 기본은 `console.warn`. */
  onWarning?(message: string): void
}

export type AuthResponse = { status: number; headers: Record<string, string>; cookies: string[]; body?: unknown }

export type AuthRoute = { method: 'GET' | 'POST'; path: string; handle(request: AuthRequest): Promise<AuthResponse> }

const SINGLE_USERNAME = 'owner'
/** 명령은 다른 프로세스에서 돈다. 로그인 방식을 이만큼만 기억하고 다시 읽는다. 세션을 만드는 자리는 기억한 것을 쓰지 않는다. */
const POLICY_MS = 10_000
const MAX_LOGIN_PASSWORD = 1024

const setupCompleted = () => problems.conflict({ reason: 'setup_completed', detail: 'The first setup is already done.' })
const invalidSetupKey = () => unauthenticated('setup_key_invalid', 'The setup key is wrong or was replaced.')
const invalidRecoveryKey = () => unauthenticated('recovery_key_invalid', 'The recovery key is wrong, used or expired.')
const invalidCredentials = () => unauthenticated('invalid_credentials', 'The name or the password is wrong.')
const proofBody = z
  .object({ key: text.optional(), previousToken: text.optional() })
  .refine((b) => (b.key === undefined) !== (b.previousToken === undefined), 'Send exactly one of key and previousToken.')
const keyBody = z.object({ key: text })
const setupBody = z.object({
  organizationName: text.optional(),
  signInPolicy: text.optional(),
  username: text.optional(),
  password: text,
  options: z.unknown().optional(),
})

export type SignInPolicyReport = {
  policy: SignInPolicy
  /** 이름 차례. `secondFactor`가 꺼진 계정은 필수인 서버에서 비밀번호를 아는 사람이 먼저 등록할 수 있다. */
  accounts: { username: string; secondFactor: boolean; recoveryCodes: number }[]
}

export type Auth = {
  /** 어댑터가 다는 `/api/auth/*`. */
  routes: AuthRoute[]
  /**
   * 모든 요청이 라우트보다 먼저 지나는 문. 첫 설정을 마치기 전의 새 서버는 화면과 첫 설정 말고 모두 401이다.
   * `pages`는 그때도 열어 둘 화면 파일이다(소문자로 맞춘 경로). `/api/` 아래는 무엇을 주든 닫힌다.
   * 옮겨 온 서버는 계정을 만들기 전에도 서비스의 토큰을 받아야 하므로 닫지 않는다.
   */
  gate(request: AuthRequest, pages?: (path: string) => boolean): Promise<void>
  /**
   * 세션 쿠키로 로그인한 사람. 없으면 null. 토큰(`Authorization`)은 보지 않는다. 서비스가 자기 토큰을 먼저 확인하고, 없을 때 부른다.
   * 상태를 바꾸는 요청이 다른 화면에서 왔으면 403을 던진다. `cookies`는 응답에 실어야 한다(세션의 기간을 늘린 쿠키).
   */
  authenticate(request: AuthRequest): Promise<WithCookies<Session | null>>
  /** `registerCore`의 `publicConfig`에 펼쳐 넣는다. */
  publicConfig(): Promise<PublicAuthConfig>
  /**
   * 서버가 뜰 때 한 번 부른다. 첫 설정이 끝나지 않았으면 새 키를 낸다.
   * `print`는 표준 출력에 바로 쓴다. 로거를 주면 키가 로그를 모으는 곳과 트레이스로 나간다.
   */
  announceSetup(print: (line: string) => void): Promise<void>
  /** `setup key` 명령. */
  createSetupKey(print: (line: string) => void): Promise<void>
  /** `admin create` 명령. 첫 설정 전이면 첫 설정이 끝난다. 규칙에 어긋나면 `HttpProblem`(400, 409)을 던진다. */
  createAdmin(input: { username: string; password: string; organizationName?: string }): Promise<void>
  /** `admin list` 명령. 관리자가 먼저다. */
  listAccounts(): Promise<{ username: string; role: 'admin' | 'user'; createdAt: Date }[]>
  /** `admin grant` 명령. */
  grantAdmin(username: string): Promise<void>
  /** `admin sign-in-policy` 명령. 지금의 로그인 방식과 계정마다의 2단계 인증. 첫 설정 전이면 `CommandError`를 던진다. */
  signInPolicy(): Promise<SignInPolicyReport>
  /**
   * 첫 설정에서 고른 로그인 방식을 바꾼다. 도는 서버의 로그인에는 바로, 이미 있는 세션에는 10초 안에 적용된다.
   * 필수로 바꾸면 2단계 인증을 거치지 않은 세션이 끊기고, 패스키만 등록했던 계정이 켜진다. 비밀번호로 바꿔도 이미 켠 계정은 그대로다.
   */
  setSignInPolicy(policy: SignInPolicy): Promise<SignInPolicyReport & { changed: boolean }>
  /** `admin reset-link` 명령과, 다른 관리자가 화면에서 만드는 링크. 앞에 낸 링크는 무효가 된다. 계정이 하나면 이름을 뺄 수 있다. */
  createRecoveryLink(
    username?: string,
    opts?: { /** 링크를 쓸 때 인증 앱, 복구 코드, 패스키를 모두 지운다. */ resetSecondFactor?: boolean },
  ): Promise<{ username: string; url: string; key: string; /** 지금 2단계 인증이 켜진 계정인가. */ secondFactor: boolean }>
}

export function createAuth<S extends z.ZodType = z.ZodType>(opts: AuthOptions<S>): Auth {
  const { pool, service, config } = opts
  const publicUrl = config.PUBLIC_URL
  const cloud = config.DEPLOYMENT_MODE === 'cloud'
  const secure = publicUrl.startsWith('https:')
  const cookiePrefix = service.name.toLowerCase().replace(/[^a-z0-9-]+/g, '-')
  const addressOf = clientAddress(config.TRUST_PROXY)
  const trusts = trustsProxy(config.TRUST_PROXY)
  const warn = (message: string) => (opts.onWarning ?? console.warn)(message)
  const engine = createEngine({
    pool,
    publicUrl,
    secret: config.AUTH_SECRET,
    cookiePrefix,
    sessionDays: opts.session?.days,
    refreshAfterHours: opts.session?.refreshAfterHours,
    previousPassword: opts.previous?.password,
  })
  const logins = new LoginLimiter()
  const keys = new KeyLimiter()
  const marks = browserMarks(config.AUTH_SECRET)
  const markCookie = `${secure ? '__Secure-' : ''}${cookiePrefix}.known_browser`
  const optionsSchema = opts.setup?.options
  if (optionsSchema && !optionsSchema.safeParse({}).success) {
    throw new TypeError('setup.options의 모든 항목에 기본값이 있어야 합니다. 첫 설정을 CLI로 마치면 기본값을 씁니다.')
  }

  // 한 번 끝난 첫 설정은 다시 열리지 않으므로 끝난 것만 기억한다.
  let completed = cloud
  let policy: SignInPolicy = 'password'
  let policyReadAt = 0
  const remember = (read: SignInPolicy) => {
    policy = read
    policyReadAt = Date.now()
  }
  const instanceState = async ({ fresh = false } = {}): Promise<store.Instance> => {
    const known = { completed: true, adopted: false, policy, key: null }
    // 시계가 뒤로 가도 기억이 늘어나지 않게 절댓값으로 본다.
    if (cloud || (completed && !fresh && Math.abs(Date.now() - policyReadAt) < POLICY_MS)) return known
    const instance = await store.readInstance(pool)
    remember(instance.policy)
    completed ||= instance.completed
    return instance
  }

  const requiresSecondFactor = () => policy === REQUIRED

  const clientOf = (request: AuthRequest) => ({
    cookie: header(request, 'cookie'),
    userAgent: header(request, 'user-agent'),
    address: addressOf({ remoteAddress: request.remoteAddress, headers: request.headers as Record<string, string | string[] | undefined> }),
  })

  const emit = async (action: AuthEvent['action'], user: AuthEvent['user'], request?: AuthRequest, more: Partial<AuthEvent> = {}) => {
    const { address, userAgent } = request ? clientOf(request) : {}
    try {
      await opts.onEvent?.({ action, outcome: 'success', user, address, userAgent, ...more })
    } catch (e) {
      // 일은 이미 끝났다. 여기서 실패로 답하면 기록이 고장 난 서버에 아무도 들어가지 못한다.
      warn(`${action}을 기록하지 못했습니다: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  const names = (username: string) => [username, service.name]

  const browserOf = (request: AuthRequest, userId: string) => marks.read(readCookie(request, markCookie), userId)
  /** 로그인을 대신하지 않는 표시라 `/api/auth`에서만 보낸다. */
  const rememberBrowser = (userId: string) =>
    `${markCookie}=${marks.create(userId)}; Max-Age=${BROWSER_MARK_DAYS * 86_400}; Path=/api/auth; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`

  function assertSameOrigin(request: AuthRequest): void {
    if (fromAnotherOrigin(request, publicUrl)) {
      throw problems.permissionDenied({ reason: 'cross_origin', detail: 'The request came from a page of another site.' })
    }
  }

  /** 비밀값을 받는 요청이 지키는 것. */
  function assertSafeTransport(request: AuthRequest): void {
    assertSameOrigin(request)
    if (secure && !cameOverHttps(request, trusts)) {
      throw problems.permissionDenied({ reason: 'https_required', detail: 'Secrets are accepted over https only.' })
    }
  }

  /** 틀린 키 하나를 세고, 답할 오류를 돌려준다. 맞는 키는 여기에 오지 않아 한도에 걸리지 않는다. */
  const wrongKey = (request: AuthRequest, problem: HttpProblem): HttpProblem => {
    const wait = keys.wrong(clientOf(request).address)
    return wait > 0 ? tooMany(wait) : problem
  }

  /** 첫 설정을 할 수 있는 사람인지 본다. `holds`는 마치는 트랜잭션에서 그사이 바뀌지 않았는지 다시 본다. */
  async function proveSetup(request: AuthRequest): Promise<{ expiresAt: Date | null; holds(instance: store.Instance): boolean }> {
    if (cloud) throw problems.notFound()
    assertSafeTransport(request)
    const instance = await instanceState()
    if (instance.completed) throw setupCompleted()
    const { key, previousToken } = parse(proofBody, request.body)

    if (previousToken !== undefined) {
      // 사람이 정한 값일 수 있어 키와 달리 한도를 넘으면 견주지 않는다.
      const attempt = keys.begin(clientOf(request).address)
      if (!attempt.ok) throw tooMany(attempt.retryAfterMs)
      let matches: boolean | undefined
      try {
        matches = instance.adopted && (await opts.setup?.verifyPreviousToken?.(previousToken))
      } catch (e) {
        attempt.release() // 견주지 못한 것은 맞혀 본 것이 아니다.
        throw e
      }
      if (!matches) throw invalidSetupKey()
      attempt.release()
      return { expiresAt: null, holds: () => true }
    }

    const given = hashKey(key!)
    if (!given || !instance.key || !sameHash(instance.key.hash, given)) throw wrongKey(request, invalidSetupKey())
    if (instance.key.expired)
      throw unauthenticated('setup_key_expired', 'The setup key is older than 24 hours. Issue a new one on the server.')
    return { expiresAt: instance.key.expiresAt, holds: ({ key: now }) => now !== null && !now.expired && sameHash(now.hash, given) }
  }

  /** 계정, 기본 조직, 서비스의 답을 한 트랜잭션에 넣고 첫 설정을 끝낸다. */
  async function finishSetup(
    client: pg.PoolClient,
    input: { username: string; passwordHash: string; organizationName: string; policy: SignInPolicy; options: z.output<S> },
  ): Promise<string> {
    const userId = await store.insertAccount(client, { username: input.username, role: 'admin', passwordHash: input.passwordHash })
    if (!userId) throw problems.conflict({ reason: 'username_taken', detail: 'The username is taken.' })
    await store.insertDefaultOrganization(client, input.organizationName)
    await store.joinDefaultOrganization(client, userId, 'owner')
    await store.completeSetup(client, input.policy)
    if (opts.setup?.save) {
      const mode = await getDbMode(client)
      if (!mode) throw new Error('core.db_mode가 없습니다. core 마이그레이션을 먼저 실행하세요.')
      // 마지막에 부른다. 여기부터 커밋까지는 조직의 역할이라 core의 표를 읽지 못한다.
      await enterTenantClient(client, DEFAULT_ORG_ID, mode)
      await opts.setup.save(client, { orgId: DEFAULT_ORG_ID, userId, options: input.options })
    }
    return userId
  }

  const defaultAnswers = () => (optionsSchema ? optionsSchema.parse({}) : {}) as z.output<S>

  async function setup(request: AuthRequest): Promise<AuthResponse> {
    const proof = await proveSetup(request)
    const body = parse(setupBody, request.body)
    const single = opts.singleAccount === true
    const organizationName = body.organizationName?.trim() || (single ? service.name : '')
    const username = normalizeUsername(body.username ?? (single ? SINGLE_USERNAME : ''))
    const chosen = policies.find((p) => p === (body.signInPolicy ?? 'password'))
    const answers = optionsSchema?.safeParse(body.options ?? {})
    assertValid([
      organizationName === ''
        ? { path: 'organizationName', code: 'required', message: 'Required.', userMessage: '조직 이름을 입력하세요.' }
        : organizationName.length > 100
          ? {
              path: 'organizationName',
              code: 'too_long',
              message: 'Must be at most 100 characters.',
              userMessage: '조직 이름은 100자를 넘을 수 없습니다.',
            }
          : null,
      chosen
        ? null
        : {
            path: 'signInPolicy',
            code: 'not_allowed',
            message: 'This server does not offer this policy.',
            userMessage: '이 서버에서 사용할 수 없는 로그인 방식입니다.',
          },
      usernameProblem(username),
      passwordProblem(body.password, names(username)),
      ...(answers && !answers.success ? zodErrors(answers.error.issues, ['options']) : []),
    ])

    const passwordHash = await engine.passwords.hash(body.password)
    const userId = await store.inTransaction(pool, async (client) => {
      const instance = await store.readInstance(client, { lock: true })
      if (instance.completed) throw setupCompleted()
      if (!proof.holds(instance)) throw invalidSetupKey()
      const options = (answers?.success ? answers.data : {}) as z.output<S>
      return finishSetup(client, { username, passwordHash, organizationName, policy: chosen!, options })
    })
    remember(chosen!)
    completed = true
    await emit('auth.setup_completed', { id: userId, username }, request)
    const account = (await store.findById(pool, userId))!
    if (second.needs(account)) return second.nextStep(request, account)
    return complete(request, account, 'password', {}, false)
  }

  /**
   * **세션을 만드는 곳은 여기뿐이다.** 비밀번호만으로 들어올 수 없는 계정이면 무엇을 확인했는지 보고 스스로 거절한다.
   * 부르는 쪽이 판단을 빠뜨려도 비밀번호만으로 열리지 않는다.
   */
  async function openSession(request: AuthRequest, account: store.AccountRow, proof: Proof): Promise<string[]> {
    const secondFactor = proof === 'totp' || proof === 'recovery_code' || proof === 'passkey'
    if (second.needs(account) && !secondFactor) throw new Error(`${proof}만으로는 세션을 만들 수 없는 계정입니다.`)
    const confirmedAt = proof === 'previous_cookie' ? null : new Date()
    return engine.issueSession(account.id, clientOf(request), { secondFactor, confirmedAt })
  }

  /** 로그인을 끝낸다. 세션과, 이 브라우저를 알아보는 표시는 여기서만 나간다. */
  async function complete(
    request: AuthRequest,
    account: store.AccountRow,
    proof: Exclude<Proof, 'previous_cookie'>,
    more: Record<string, unknown> = {},
    record = true,
  ): Promise<AuthResponse> {
    const cookies = await openSession(request, account, proof)
    if (record) await emit('auth.login_succeeded', { id: account.id, username: account.username }, request, { method: proof })
    const left = account.secondFactor ? { recoveryCodesLeft: await store.countRecoveryCodes(pool, account.id) } : {}
    const { id, username, name, email, role } = account
    const user: SessionUser = { id, username, name, email: realEmail(email), role }
    return {
      status: 200,
      headers: NO_STORE,
      cookies: [...cookies, rememberBrowser(id), ...second.clearStep(request)],
      body: { status: 'signed_in', user, ...left, ...more },
    }
  }

  async function signIn(request: AuthRequest): Promise<AuthResponse> {
    assertSafeTransport(request)
    const { login: written, password } = parse(z.object({ login: text.optional(), password: text }), request.body)
    if (written === undefined && !opts.singleAccount) assertValid([{ path: 'login', code: 'required', message: 'Required.' }])
    const login = normalizeUsername(written ?? '')
    const account = written === undefined ? await store.findOnlyAccount(pool) : await store.findByLogin(pool, login)
    const client = clientOf(request)
    const browser = account ? browserOf(request, account.id) : undefined
    const attempt = logins.begin({ login, address: client.address, browser })
    if (!attempt.ok) throw tooMany(attempt.retryAfterMs)

    let matches: boolean
    try {
      matches = password.length <= MAX_LOGIN_PASSWORD && (await engine.verifyPassword(account?.passwordHash ?? null, password))
    } catch (e) {
      // 견주지 못한 것은 맞혀 본 것이 아니다.
      attempt.release()
      throw e
    }
    if (!matches || !account) {
      const known = account && { id: account.id, username: account.username }
      await emit('auth.login_failed', known, request, { outcome: 'failure', method: 'password' })
      throw invalidCredentials()
    }
    attempt.release()
    await instanceState({ fresh: true }) // 명령이 방금 바꿨거나, 서버가 막 떠서 아직 읽지 않았을 수 있다.
    return second.needs(account) ? second.nextStep(request, account) : complete(request, account, 'password')
  }

  /** 옛 쿠키 하나로 동시에 온 요청들이 세션을 하나씩 만들지 않게 한다. */
  const adopting = new Map<string, Promise<WithCookies<StoredSession | null>>>()

  async function adoptSession(request: AuthRequest): Promise<WithCookies<StoredSession | null>> {
    const userId = await opts.previous?.sessions?.find(request)
    const account = userId ? await store.findById(pool, userId) : null
    await instanceState({ fresh: true }) // `signIn`과 같은 까닭.
    // 옛 로그인은 2단계 인증을 묻지 않았다. 필요한 사람은 다시 로그인한다.
    if (!account || second.needs(account)) return { value: null, cookies: [] }
    const cookies = await openSession(request, account, 'previous_cookie')
    const { value } = await engine.readSession({ ...clientOf(request), cookie: cookieHeader(cookies) })
    return { value, cookies: [...cookies, rememberBrowser(account.id)] }
  }

  async function currentSession(request: AuthRequest): Promise<WithCookies<StoredSession | null>> {
    const client = clientOf(request)
    const found = await engine.readSession(client)
    await instanceState()
    // 만드는 곳뿐 아니라 읽는 곳에서도 본다. 앞 버전으로 되돌린 동안이나 방식을 바꾸는 순간에 비밀번호만으로 만들어진 세션이 살아남지 않게 한다.
    if (found.value && (found.value.needsSecondFactor || requiresSecondFactor()) && !found.value.secondFactor)
      return { value: null, cookies: [] }
    if (found.value || !client.cookie || !opts.previous?.sessions) return found
    const pending = adopting.get(client.cookie) ?? adoptSession(request).finally(() => adopting.delete(client.cookie!))
    adopting.set(client.cookie, pending)
    return pending
  }

  async function authenticate(request: AuthRequest): Promise<WithCookies<StoredSession | null>> {
    const session = await currentSession(request)
    if (session.value && changesState(request)) assertSameOrigin(request)
    return session
  }

  async function signOut(request: AuthRequest): Promise<AuthResponse> {
    assertSameOrigin(request)
    const { value } = await engine.readSession(clientOf(request))
    const cookies = [...(await engine.signOut(clientOf(request))), ...((await opts.previous?.sessions?.revoke(request)) ?? [])]
    if (value) await emit('auth.logged_out', value.user, request)
    return { status: 204, headers: NO_STORE, cookies }
  }

  /** 새 비밀번호를 저장하고 세션을 끊는다. 옮기는 동안에는 옛 표와 옛 세션까지 같은 트랜잭션이다. */
  async function replacePassword(client: pg.ClientBase, userId: string, hash: string, keepSession?: string): Promise<void> {
    await store.savePassword(client, userId, hash)
    await opts.previous?.savePassword?.(client, { userId, hash })
    await endSessions(client, userId, keepSession)
  }

  /** 그 사람의 세션을 끊는다. `keep`은 남긴다. */
  async function endSessions(client: pg.ClientBase, userId: string, keep?: string): Promise<void> {
    await store.deleteSessions(client, userId, keep)
    await opts.previous?.sessions?.revokeAll(client, userId)
  }

  /** 로그인한 사람에게 비밀번호를 다시 묻는다. 틀리면 그 세션의 횟수로 세고 던진다. */
  async function checkPassword(request: AuthRequest, session: StoredSession, password: string): Promise<store.AccountRow> {
    const { id, username } = session.user
    const attempt = logins.begin({ login: username, address: clientOf(request).address, browser: `session ${session.id}` })
    if (!attempt.ok) throw tooMany(attempt.retryAfterMs)
    let account: store.AccountRow | null
    let matches: boolean
    try {
      account = await store.findById(pool, id)
      matches = account?.passwordHash != null && (await engine.passwords.verify(account.passwordHash, password))
    } catch (e) {
      attempt.release() // 견주지 못한 것은 맞혀 본 것이 아니다.
      throw e
    }
    if (!matches || !account) throw invalidCredentials()
    attempt.release()
    return account
  }

  async function changePassword(request: AuthRequest): Promise<AuthResponse> {
    const { value: session, cookies } = await authenticate(request)
    if (!session) throw problems.unauthenticated()
    assertSafeTransport(request)
    const { currentPassword, newPassword } = parse(z.object({ currentPassword: text, newPassword: text }), request.body)
    const { user } = session
    await checkPassword(request, session, currentPassword)
    const problem = passwordProblem(newPassword, names(user.username))
    assertValid([problem && { ...problem, path: 'newPassword' }])
    const hash = await engine.passwords.hash(newPassword)
    await store.inTransaction(pool, (client) => replacePassword(client, user.id, hash, session.id))
    await emit('auth.password_changed', { id: user.id, username: user.username }, request)
    return { status: 204, headers: NO_STORE, cookies }
  }

  async function proveRecovery(request: AuthRequest): Promise<{ hash: Buffer; link: store.RecoveryLink }> {
    assertSafeTransport(request)
    const hash = hashKey(parse(keyBody, request.body).key)
    const link = hash && (await store.findRecovery(pool, hash))
    if (!link) throw wrongKey(request, invalidRecoveryKey())
    return { hash, link }
  }

  async function recover(request: AuthRequest): Promise<AuthResponse> {
    const { hash: key, link } = await proveRecovery(request)
    const { password } = parse(z.object({ password: text }), request.body)
    assertValid([passwordProblem(password, names(link.username))])
    const hash = await engine.passwords.hash(password)
    await store.inTransaction(pool, async (client) => {
      if (!(await store.consumeRecovery(client, key))) throw invalidRecoveryKey()
      if (link.resetsSecondFactor) await second.reset(client, link.userId)
      await replacePassword(client, link.userId, hash)
    })
    const { userId: id, username, resetsSecondFactor: secondFactorReset } = link
    await emit('auth.account_recovered', { id, username }, request, { secondFactorReset })
    // 로그인시키지 않는다. 2단계 인증을 건너뛰는 길이 된다. 이 브라우저가 남의 실패에 막히지 않게 표시만 준다.
    return { status: 204, headers: NO_STORE, cookies: [rememberBrowser(link.userId)] }
  }

  const ok = (body: unknown): AuthResponse => ({ status: 200, headers: NO_STORE, cookies: [], body })

  const second = createSecondFactor({
    pool,
    publicUrl,
    serviceName: service.name,
    authSecret: config.AUTH_SECRET,
    cookie: { name: `${secure ? '__Secure-' : ''}${cookiePrefix}.sign_in_step`, secure },
    options: opts.secondFactor,
    warn,
    assertSafeTransport,
    clientOf,
    browserOf,
    emit,
    authenticate,
    required: requiresSecondFactor,
    refreshPolicy: () => instanceState({ fresh: true }),
    complete,
    checkPassword,
    endSessions,
  })
  const policies: SignInPolicy[] = second.offered ? ['password', 'password_and_second_factor'] : ['password']

  const routes: AuthRoute[] = [
    { method: 'POST', path: '/api/auth/setup/check', handle: async (r) => ok({ expiresAt: (await proveSetup(r)).expiresAt }) },
    { method: 'POST', path: '/api/auth/setup', handle: setup },
    { method: 'POST', path: '/api/auth/sign-in', handle: signIn },
    { method: 'POST', path: '/api/auth/sign-out', handle: signOut },
    {
      method: 'GET',
      path: '/api/auth/session',
      handle: async (request) => {
        const { value, cookies } = await authenticate(request)
        if (!value) throw problems.unauthenticated()
        return { ...ok({ user: value.user, expiresAt: value.expiresAt }), cookies }
      },
    },
    { method: 'POST', path: '/api/auth/change-password', handle: changePassword },
    {
      method: 'POST',
      path: '/api/auth/recover/check',
      handle: async (request) => {
        const { link } = await proveRecovery(request)
        return ok({ username: link.username, expiresAt: link.expiresAt, resetsSecondFactor: link.resetsSecondFactor })
      },
    },
    { method: 'POST', path: '/api/auth/recover', handle: recover },
    ...second.routes,
  ]

  let warnedAboutProxy = false
  /** 믿지 않는 사설 주소가 `X-Forwarded-For`를 보내면 `TRUST_PROXY`를 빠뜨린 것이다. 모든 사람이 그 주소 하나로 보인다. */
  function watchProxy(request: AuthRequest): void {
    const { remoteAddress } = request
    if (warnedAboutProxy || !remoteAddress || request.headers['x-forwarded-for'] === undefined) return
    if (trusts(remoteAddress) || !isPrivateAddress(remoteAddress)) return
    warnedAboutProxy = true
    warn(
      `프록시(${remoteAddress})가 X-Forwarded-For를 보내지만 TRUST_PROXY에 없습니다. 모든 사람이 이 주소 하나로 보여, 남이 틀린 비밀번호로 다른 사람의 새 브라우저까지 막을 수 있습니다. TRUST_PROXY에 이 주소나 대역을 적으세요.`,
    )
  }

  async function gate(request: AuthRequest, pages: (path: string) => boolean = () => true): Promise<void> {
    watchProxy(request)
    if (completed && !cloud) return
    const path = normalizePath(request.path)
    if (cloud) {
      if (path === '/setup' || path?.startsWith('/setup/')) throw problems.notFound()
      return
    }
    if (path !== null) {
      if (OPEN_PATHS.has(path) || path.startsWith('/api/auth/')) return
      const api = path === '/api' || path.startsWith('/api/')
      if (!api && !changesState(request) && pages(path)) return
    }
    const instance = await instanceState()
    if (!instance.completed && !instance.adopted) throw problems.unauthenticated()
  }

  const setupFirst = () => new CommandError('초기 설정을 먼저 마치세요. 로그인 방식은 초기 설정에서 고릅니다.')
  const assertOwnPolicy = () => {
    if (cloud) throw new CommandError('cloud에는 서버 전체의 로그인 방식이 없습니다.')
  }

  const link = (page: 'setup' | 'recover', key: string) => `${publicUrl}/${page}#${key}`

  /** 새 키를 내고 계약의 글로 출력한다. 앞의 키는 무효가 된다. */
  async function printSetupKey(print: (line: string) => void, adopted: boolean): Promise<boolean> {
    const key = createKey()
    if (!(await store.saveSetupKey(pool, key.hash))) return false
    for (const line of [
      adopted ? `${service.name}의 로그인 계정을 만들어야 합니다.` : `${service.name}의 초기 설정이 필요합니다.`,
      '24시간 안에 아래 링크를 여세요. 한 번만 사용할 수 있습니다.',
      '',
      `  ${link('setup', key.text)}`,
      '',
      `다른 주소로 접속하면 그 주소의 /setup에서 키를 입력하세요: ${key.text}`,
      `새 키 발급: ${service.command} setup key`,
    ]) {
      print(line)
    }
    return true
  }

  /** 명령에서만 부른다. 사람이 고칠 수 있는 오류는 메시지를 그대로 보인다. */
  async function requireAccount(username: string | undefined): Promise<store.AccountRow> {
    const account = username === undefined ? await store.findOnlyAccount(pool) : await store.findByLogin(pool, normalizeUsername(username))
    if (account) return account
    throw new CommandError(
      username === undefined
        ? '사용자 이름을 입력하세요. 계정이 하나일 때만 생략할 수 있습니다.'
        : `계정이 없습니다: ${username}. ${service.command} admin list로 확인하세요.`,
    )
  }

  return {
    routes,
    gate,

    async authenticate(request) {
      const { value, cookies } = await authenticate(request)
      return { value: value && { id: value.id, expiresAt: value.expiresAt, user: value.user }, cookies }
    },

    async publicConfig() {
      const { completed: done, adopted } = await instanceState()
      const previousToken = adopted && opts.setup?.verifyPreviousToken !== undefined
      const open = { required: true as const, signInPolicies: policies, previousToken }
      return {
        auth: {
          setup: cloud ? null : done ? { required: false as const } : open,
          methods: ['password', ...((await second.passkeysInUse()) ? ['passkey'] : [])],
          secondFactors: second.addable,
          singleAccount: opts.singleAccount === true,
        },
      }
    },

    async announceSetup(print: (line: string) => void): Promise<void> {
      const { completed: done, adopted } = await instanceState()
      await second.warnAboutMovedPasskeys()
      if (requiresSecondFactor() && !second.offered)
        warn('이 서버는 2단계 인증이 필수인데 secondFactor 옵션이 없습니다. 아직 등록하지 않은 사람은 로그인할 수 없습니다.')
      if (done) return
      // 계정이 있는데 끝나지 않은 것은 옮기다 만 것이다. 키를 내면 남의 계정이 있는 서버에 새 관리자가 생긴다.
      if (await store.hasAccounts(pool)) {
        await store.completeSetup(pool)
        completed = true
        return
      }
      await printSetupKey(print, adopted)
    },

    async createSetupKey(print: (line: string) => void): Promise<void> {
      if (cloud) throw new CommandError('cloud에는 첫 설정이 없습니다.')
      const { adopted } = await instanceState()
      if (!(await printSetupKey(print, adopted)))
        throw new CommandError(`이미 초기 설정을 마쳤습니다. 로그인할 수 없으면 ${service.command} admin reset-link를 사용하세요.`)
    },

    async createAdmin(input: { username: string; password: string; organizationName?: string }): Promise<void> {
      const username = normalizeUsername(input.username)
      assertValid([usernameProblem(username), passwordProblem(input.password, names(username))])
      const passwordHash = await engine.passwords.hash(input.password)
      const userId = await store.inTransaction(pool, async (client) => {
        const instance = cloud ? { completed: true } : await store.readInstance(client, { lock: true })
        if (opts.singleAccount && (await store.hasAccounts(client))) throw new CommandError('이 서비스의 계정은 하나입니다.')
        if (!instance.completed) {
          const organizationName = input.organizationName?.trim() || service.name
          return finishSetup(client, { username, passwordHash, organizationName, policy: 'password', options: defaultAnswers() })
        }
        const id = await store.insertAccount(client, { username, role: 'admin', passwordHash })
        if (!id) throw problems.conflict({ reason: 'username_taken', detail: 'The username is taken.' })
        await store.joinDefaultOrganization(client, id, 'admin')
        return id
      })
      await emit('auth.account_created', { id: userId, username })
    },

    async listAccounts(): Promise<{ username: string; role: 'admin' | 'user'; createdAt: Date }[]> {
      const { rows } = await pool.query(
        `SELECT username, role, created_at AS "createdAt" FROM core."user" ORDER BY role = 'admin' DESC, username`,
      )
      return rows
    },

    async grantAdmin(username: string): Promise<void> {
      const { id, username: name } = await requireAccount(username)
      await pool.query(`UPDATE core."user" SET role = 'admin', updated_at = now() WHERE id = $1`, [id])
      await emit('auth.admin_granted', { id, username: name })
    },

    async signInPolicy() {
      assertOwnPolicy()
      const { completed: done } = await instanceState({ fresh: true })
      if (!done) throw setupFirst()
      return { policy, accounts: await store.listFactors(pool) }
    },

    async setSignInPolicy(next) {
      assertOwnPolicy()
      if (next === REQUIRED && !second.offered)
        throw new CommandError(
          '이 서비스에는 2단계 인증을 등록하는 화면이 없습니다. 필수로 바꾸면 아무도 로그인할 수 없어 바꾸지 않았습니다.',
        )
      const before = await store.inTransaction(pool, async (client) => {
        const instance = await store.readInstance(client, { lock: true })
        if (!instance.completed) throw setupFirst()
        await store.setPolicy(client, next)
        if (next === REQUIRED) await second.requireOfEverybody(client)
        return instance.policy
      })
      remember(next)
      const changed = before !== next
      if (changed) await emit('auth.sign_in_policy_changed', null, undefined, { signInPolicy: { before, after: next } })
      return { policy: next, changed, accounts: await store.listFactors(pool) }
    },

    async createRecoveryLink(username, { resetSecondFactor = false } = {}) {
      const account = await requireAccount(username)
      const key = createKey()
      await store.saveRecoveryKey(pool, account.id, key.hash, resetSecondFactor)
      await emit('auth.recovery_link_created', { id: account.id, username: account.username })
      return { username: account.username, url: link('recover', key.text), key: key.text, secondFactor: account.secondFactor }
    },
  }
}

const OPEN_PATHS: ReadonlySet<string> = new Set(['/health', '/ready', '/api/config'])

/** 방금 받은 `Set-Cookie`를 다음 요청의 `Cookie`로. */
const cookieHeader = (cookies: string[]) => cookies.map((c) => c.split(';', 1)[0]).join('; ')
