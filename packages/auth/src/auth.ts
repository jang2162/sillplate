import { DEFAULT_ORG_ID } from '@sillplate/config'
import { enterTenantClient, getDbMode } from '@sillplate/db'
import type { QueryClient } from '@sillplate/db'
import { clientAddress, HttpProblem, problems, trustsProxy } from '@sillplate/http'
import type pg from 'pg'
import { z } from 'zod'
import { createAppSignIn } from './app-sign-in.ts'
import { CommandError } from './command-error.ts'
import { createConnect } from './connect.ts'
import type { PublicAuthConfig, SecondFactorMethod, SessionUser, SignInPolicy } from './contract.ts'
import { createEngine, realEmail } from './engine.ts'
import type { StoredSession } from './engine.ts'
import { createKey, hashKey, sameHash } from './key.ts'
import { isPrivateAddress, KeyLimiter, LoginLimiter } from './limits.ts'
import { deriveUsername, normalizeUsername, passwordProblem, usernameProblem } from './policy.ts'
import { assertValid, NO_STORE, parse, text, tooMany, unauthenticated, zodErrors } from './problem.ts'
import {
  BROWSER_MARK_DAYS,
  browserMarks,
  cameOverHttp,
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
import { textsOf } from './texts.ts'
import type { AuthLanguage } from './texts.ts'
import type { ConnectOptions, PasswordFormat, SecondFactorOptions, Session, WithCookies } from './types.ts'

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

export type CreatedAccount = {
  id: string
  username: string
  role: 'admin' | 'user'
  /** 기본 조직. 없는 서버(cloud, 자기 조직을 옮겨 온 서버)에서는 null이다. 어느 조직에 넣을지 서비스가 정한다. */
  orgId: string | null
  organizationRole: 'owner' | 'admin' | null
  /** `NewlyCreated`의 것과 같다. */
  passwordHash?: string
}

/** 로그인을 막는 까닭. `userMessage`는 비밀번호를 맞힌 사람에게 그대로 보인다. 없으면 기본 문구를 쓴다. */
export type SignInBlock = { userMessage?: string }

export type NewAccountInput = {
  /** 주면 이 이름만 쓴다. 겹치면 409(`username_taken`)다. */
  username?: string
  /** 사용자 이름을 묻지 않는 서비스가 주는 바탕. 규칙에 맞지 않으면 이메일의 앞부분으로 만들고, 겹치면 뒤에 숫자를 붙인다. */
  usernameHint?: string
  /** 로그인 이름으로도 쓴다. 겹치면 409(`email_taken`)다. */
  email?: string
  /** 그 사람의 것임을 서비스가 확인했다(초대 메일의 링크로 들어옴 등). 확인하지 않았으면 로그인 이름으로만 쓴다. */
  emailVerified?: boolean
  /** 보일 이름. 없으면 사용자 이름이다. */
  name?: string
  password: string
  /** 서버 전체의 역할. 기본은 `user`. */
  role?: 'admin' | 'user'
  /** 넣을 조직. 기본은 기본 조직이고, 역할은 `role`을 따른다. 빈 목록이면 어디에도 넣지 않는다. */
  organizations?: { id: string; role: 'owner' | 'admin' | 'member' | 'guest' }[]
}

export type NewlyCreated = {
  id: string
  username: string
  /**
   * 저장한 해시. `previous.savePassword`를 준 동안에만 온다. 그 함수는 서비스의 줄이 아직 없어 여기서는 부를 수 없으므로,
   * 서비스가 같은 트랜잭션에서 옛 표에 넣는다. 빠뜨리면 앞 버전으로 되돌렸을 때 이 사람만 로그인하지 못한다. 응답에 싣지 않는다.
   */
  passwordHash?: string
}

/** 쿠키로 알아본 사람. `session`이 null이면 옛 로그인의 쿠키다. 아직 core의 세션이 없다. */
export type PeekedSession = { user: SessionUser; session: { id: string; expiresAt: Date } | null }

export type SecretsReport = {
  /** 지금 첫 키의 이름. */
  primaryKey: string
  /** 이번에 다시 암호화한 수. */
  renewed: number
  /** 아직 다른 키로 잠긴 수. 키의 이름마다. 비어 있어야 그 키를 뺄 수 있다. */
  left: Record<string, number>
  /** 읽지 못한 계정과, 그 값을 잠근 키. 키를 이미 뺐거나 값이 망가졌다. */
  unreadable: { username: string; key: string }[]
  /**
   * 이 서버가 아는 키가 첫 키 하나뿐이면 true, 아니면 없다. 그때는 `left`가 비어 있어도 **옛 키를 빼도 된다는 뜻이 아니다.**
   * 새 키를 더했는데 서버가 아직 읽지 않은 것일 수 있다(`docker compose restart`는 바뀐 `.env`를 읽지 않는다).
   */
  onlyKey?: true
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
    | 'auth.recovery_link_revoked'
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
    /** 브라우저가 프로그램의 연결을 승인하거나 거부했다(`connect`). `connected`는 토큰을 만든 것, `connect_failed`는 숫자를 틀린 것이다. */
    | 'auth.connect_approved'
    | 'auth.connect_denied'
    | 'auth.connected'
    | 'auth.connect_failed'
  /** `denied`는 `blockSignIn`이 막은 것이다. */
  outcome: 'success' | 'failure' | 'denied'
  /** 계정을 모르면 null이다. 로그인 칸에 비밀번호를 친 것일 수 있어 친 글자는 싣지 않는다. */
  user: { id: string; username: string } | null
  /** 로그인(`login_succeeded`, `login_failed`)이 무엇으로 끝났는지. */
  method?: 'password' | SecondFactorMethod
  /** 앱이 브라우저에서 확인받은 로그인이다(`appSignIn`). `login_succeeded`와 `login_failed`에만 온다. */
  throughBrowser?: true
  /** `connect`의 일에서 프로그램이 적은 이름. 믿을 수 없는 글이고 비어 있을 수 있다. */
  connection?: string
  /** `account_recovered`에서 2단계 인증까지 지웠는지. */
  secondFactorReset?: boolean
  /** `sign_in_policy_changed`에서. */
  signInPolicy?: { before: SignInPolicy; after: SignInPolicy }
  address?: string
  userAgent?: string
}

export type AuthOptions<S extends z.ZodType = z.ZodType, D extends z.ZodType = z.ZodType> = {
  pool: pg.Pool
  config: { PUBLIC_URL: string; DEPLOYMENT_MODE: 'selfhost' | 'cloud'; AUTH_SECRET: string; TRUST_PROXY?: string }
  /**
   * `name`은 로그의 글, 쿠키의 이름, 비밀번호 검사에 쓴다. 바꾸면 모두 다시 로그인한다.
   * `command`는 안내에 보일 명령의 앞부분이다. 예: `docker compose exec mintage mintage-server`.
   */
  service: { name: string; command: string }
  /** 서버가 내는 글의 언어: 설정 안내, 명령의 출력, 입력 칸의 오류, 경고. 기본은 `ko`. 화면의 글은 `createAuthClient({ messages })`로 바꾼다. */
  language?: AuthLanguage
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
  /**
   * 패스키를 쓸 수 없는 앱(데스크톱 앱의 웹뷰)이 브라우저에서 확인받아 로그인하게 한다(ADR-0014).
   * **앱과 브라우저의 화면을 만든 뒤에 주세요.** 기본은 꺼져 있고 그 주소가 없다.
   */
  appSignIn?: boolean
  /**
   * CLI와 앱을 로그인한 브라우저에서 승인해 연결하게 한다(ADR-0015). 2단계 인증을 켠 사람은 비밀번호만으로 연결할 수 없어 이 길이 필요하다.
   * **승인 화면(`/connect`)을 만든 뒤에 주세요.** 주지 않으면 그 주소가 없다. 토큰을 만들고 저장하는 것은 서비스다.
   */
  connect?: ConnectOptions<D>
  /**
   * 로그인을 막을 계정인가(비활성, 정지). 아니면 null. 던지면 아무도 들이지 않는다.
   * 그 사람임이 확인된 **뒤에만** 부른다. 비밀번호를 모르는 사람은 막힌 계정인지 알 수 없다. 비밀번호, 둘째 단계, 패스키, 복구 링크,
   * 옛 쿠키가 모두 이것을 지난다. 이미 로그인한 세션은 보지 않으므로, 막았다고 저장한 **다음에** `endSessions`를 부른다.
   */
  blockSignIn?(account: { id: string; username: string }): Promise<SignInBlock | null>
  /**
   * 첫 관리자와 `admin create`로 만든 계정을 서비스의 표에도 넣는다. 계정을 만드는 트랜잭션에서 불리고, 던지면 계정도 없던 일이 된다.
   * **조직으로 좁히지 않은 채 불린다.** 조직별 표에는 `enterTenantClient`로 좁힌 뒤 넣는다. 여기서 좁히면 서비스가 조직별이 아닌
   * 자기 표에 쓸 수 없다. `createAccount`로 만든 계정에는 부르지 않는다.
   */
  saveAccount?(client: pg.ClientBase, account: CreatedAccount): Promise<unknown>
  /**
   * 끊은 세션의 번호. 그 세션으로 연 연결(WebSocket)을 닫을 자리다. 커밋한 뒤 부른다.
   * **이 프로세스가 끊은 것만 온다.** 명령과 다른 인스턴스가 끊은 것은 `liveSessions`로 묻는다.
   * 옛 쿠키로 연 연결에는 세션 번호가 없다. `previous.sessions.revokeAll`에서 닫는다.
   */
  onSessionsEnded?(sessionIds: string[]): unknown
  /** 감사 기록에 남길 일. 커밋한 뒤 부른다. 비밀값은 들어 있지 않다. */
  onEvent?(event: AuthEvent): unknown
  /** 기본은 `console.warn`. */
  onWarning?(message: string): void
}

export type AuthResponse = { status: number; headers: Record<string, string>; cookies: string[]; body?: unknown }

/** 로그인을 끝낼 때 부르는 쪽이 더하는 것. */
export type Completion = {
  /** 답에 더 실을 것. */
  body?: Record<string, unknown>
  /** false면 `login_succeeded`를 남기지 않는다. 다른 일로 이미 남긴 것이다. */
  record?: boolean
  /** 본인임을 확인한 때. 기본은 지금이다. */
  confirmedAt?: Date
  throughBrowser?: true
  /** 이 패스키로 확인했다. 그사이 지웠으면 거절한다. */
  passkeyId?: string
  /** 이때 등록한 인증 앱의 코드로 확인했다. 그사이 바꾸거나 뺐으면 거절한다. 키만 바꿔 다시 암호화한 것은 같은 앱이다. */
  totpSince?: Date
  /** 비밀번호를 거치지 않은 로그인. 그사이 비밀번호가 바뀌어도 상관없다. */
  withoutPassword?: true
  /** 확인한 것이 그사이 바뀌었을 때의 답. 기본은 비밀번호부터 다시다. */
  outdated?: () => HttpProblem
}

/** 로그인이 확인한 것. 세션을 만든 다음 한 번 더 본다. */
type Basis = Pick<Completion, 'passkeyId' | 'totpSince' | 'withoutPassword'>

export type AuthRoute = { method: 'GET' | 'POST'; path: string; handle(request: AuthRequest): Promise<AuthResponse> }

const SINGLE_USERNAME = 'owner'
/** 명령은 다른 프로세스에서 돈다. 로그인 방식을 이만큼만 기억하고 다시 읽는다. 세션을 만드는 자리는 기억한 것을 쓰지 않는다. */
const POLICY_MS = 10_000
const MAX_LOGIN_PASSWORD = 1024

const setupCompleted = () => problems.conflict({ reason: 'setup_completed', detail: 'The first setup is already done.' })
const invalidSetupKey = () => unauthenticated('setup_key_invalid', 'The setup key is wrong or was replaced.')
const invalidRecoveryKey = () => unauthenticated('recovery_key_invalid', 'The recovery key is wrong, used or expired.')
const invalidCredentials = () => unauthenticated('invalid_credentials', 'The name or the password is wrong.')
const accountBlocked = (userMessage: string) =>
  problems.permissionDenied({ reason: 'account_blocked', detail: 'This account may not sign in.', userMessage })
const httpsRequired = () => problems.permissionDenied({ reason: 'https_required', detail: 'Secrets are accepted over https only.' })
const isBlocked = (e: unknown) => e instanceof HttpProblem && e.reason === 'account_blocked'
const setupRequired = () => problems.conflict({ reason: 'setup_required', detail: 'Finish the first setup first.' })
const taken = (what: 'username' | 'email') => problems.conflict({ reason: `${what}_taken`, detail: `The ${what} is taken.` })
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
  /** `createAuth`에 준 언어. 명령이 이 언어로 출력한다. */
  readonly language: AuthLanguage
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
  /**
   * `authenticate`와 같지만 아무것도 바꾸지 않는다. 응답에 쿠키를 실을 수 없는 자리(WebSocket의 악수)에서 쓴다.
   * 세션의 기간을 늘리지 않고, 옛 쿠키를 새 세션으로 바꾸지 않는다. 다른 사이트의 화면이 열었으면 GET이어도 403을 던진다.
   */
  peekSession(request: AuthRequest): Promise<PeekedSession | null>
  /**
   * 그 가운데 지금도 통하는 세션. 질의 하나로 답한다. 오래 열어 두는 연결은 1분쯤마다 물어 빠진 것을 닫는다.
   * 명령과 다른 인스턴스가 끊은 것, 기한이 지난 것, 로그인 방식이 바뀌어 통하지 않게 된 것까지 드러난다.
   */
  liveSessions(sessionIds: readonly string[]): Promise<Set<string>>
  /**
   * 비밀번호를 받아 토큰을 주는 서비스의 옛 길이 부른다(사람이 없는 자리의 CLI, 업데이트하지 않은 앱). 비밀번호만으로 들어올 수 있는
   * 사람이면 그 사람이고, 아니면 던진다. 세션은 만들지 않는다. 시도 제한, `blockSignIn`, 감사 기록은 로그인과 같다.
   * 2단계 인증을 켠 사람은 403 `second_factor_required`, 필수인 서버에서 아직 등록하지 않은 사람은 403 `second_factor_setup_required`다.
   * 무엇을 하라고 알릴지는 서비스가 정한다.
   */
  passwordAlone(request: AuthRequest, input: { login?: string; password: string }): Promise<SessionUser>
  /**
   * 오래 기다릴 수 있는 쓰기가 커밋할 때까지 그 세션이 끝나지 않게 붙든다. 통하는 세션이면 true다. 보는 것은 `authenticate`와 같다
   * (기한, 끊김, 필요한 2단계 인증). **조직으로 좁히기 전에** 부른다. `withTenant`와 `withTenantClient`의 `before`가 그 자리다.
   * 로그아웃과 비밀번호 변경은 그 커밋을 기다린다. 붙든 뒤에 계정이나 멤버의 줄을 잠가도 된다. core는 늘 세션을 먼저 잠근다.
   */
  holdSession(client: QueryClient, sessionId: string): Promise<boolean>
  /** 그 사람의 세션을 모두 끊는다. `keep`은 남길 세션의 번호다. 옛 로그인의 세션까지 끊는다. */
  endSessions(userId: string, opts?: { keep?: string }): Promise<void>
  /**
   * 서비스가 연 트랜잭션에서 계정을 만든다(초대로 가입). 되돌리면 계정도 없다.
   * **조직으로 좁히기 전에 부른다.** 좁힌 뒤의 역할은 core의 표를 쓰지 못한다. 규칙에 어긋나면 `HttpProblem`(400, 409)을 던지고,
   * 그래도 트랜잭션은 살아 있다. 커밋을 여기서 알 수 없어 `onEvent`와 `saveAccount`를 부르지 않는다.
   */
  createAccount(client: pg.ClientBase, input: NewAccountInput): Promise<NewlyCreated>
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
  /** 낸 복구 링크를 거둔다. 계정을 막을 때 부른다. 쓸 수 있는 링크가 있었으면 true. */
  revokeRecoveryLink(userId: string): Promise<boolean>
  /**
   * `secrets renew` 명령. 인증 앱의 비밀값을 첫 키로 다시 암호화한다. 하나씩 저장하므로 중간에 꺼져도 다시 부르면 된다.
   * 도는 서버를 새 키로 모두 다시 띄운 뒤에 부른다. 옛 설정으로 도는 서버는 옛 키로 계속 저장한다.
   */
  renewSecrets(): Promise<SecretsReport>
}

export function createAuth<S extends z.ZodType = z.ZodType, D extends z.ZodType = z.ZodType>(opts: AuthOptions<S, D>): Auth {
  const { pool, service, config, language = 'ko' } = opts
  const texts = textsOf(language)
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
      warn(texts.eventNotRecorded(action, e instanceof Error ? e.message : String(e)))
    }
  }

  /** 커밋한 뒤에 부른다. 연결을 닫지 못해도 세션은 이미 끊겼다. */
  const sessionsEnded = async (ids: string[]) => {
    if (ids.length === 0) return
    try {
      await opts.onSessionsEnded?.(ids)
    } catch (e) {
      warn(texts.sessionsNotClosed(e instanceof Error ? e.message : String(e)))
    }
  }

  /** 그 사람임이 확인된 뒤에만 부른다. 먼저 부르면 비밀번호를 모르는 사람도 막힌 계정을 알아본다. */
  async function assertNotBlocked({ id, username }: { id: string; username: string }): Promise<void> {
    const block = await opts.blockSignIn?.({ id, username })
    if (block) throw accountBlocked(block.userMessage ?? texts.accountBlocked)
  }

  /** 로그인하려던 것이 막혔으면 남긴다. */
  async function admit(request: AuthRequest, account: { id: string; username: string }, more: Partial<AuthEvent> = {}): Promise<void> {
    try {
      await assertNotBlocked(account)
    } catch (e) {
      if (isBlocked(e)) await emitBlocked(request, account, more)
      throw e
    }
  }
  const emitBlocked = (request: AuthRequest, { id, username }: { id: string; username: string }, more: Partial<AuthEvent>) =>
    emit('auth.login_failed', { id, username }, request, { outcome: 'denied', ...more })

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
    if (secure && !cameOverHttps(request, trusts)) throw httpsRequired()
  }

  /** 브라우저의 화면이 아닌 프로그램의 요청이 지키는 것. 쿠키를 보지 않으므로 출처를 가리지 않는다. */
  function assertNotPlain(request: AuthRequest): void {
    if (secure && cameOverHttp(request, trusts)) throw httpsRequired()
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
    if (!userId) throw taken('username')
    await store.insertDefaultOrganization(client, input.organizationName)
    await store.joinDefaultOrganization(client, userId, 'owner')
    await store.completeSetup(client, input.policy)
    // 서비스의 함수는 마지막에 부른다. 조직으로 좁히면 커밋까지 core의 표를 읽지 못한다.
    const mode = opts.setup?.save && (await getDbMode(client))
    await opts.saveAccount?.(client, {
      id: userId,
      username: input.username,
      role: 'admin',
      orgId: DEFAULT_ORG_ID,
      organizationRole: 'owner',
      ...hashForOldTables(input.passwordHash),
    })
    if (opts.setup?.save) {
      if (!mode) throw new Error('core.db_mode가 없습니다. core 마이그레이션을 먼저 실행하세요.')
      await enterTenantClient(client, DEFAULT_ORG_ID, mode)
      await opts.setup.save(client, { orgId: DEFAULT_ORG_ID, userId, options: input.options })
    }
    return userId
  }

  const hashForOldTables = (passwordHash: string) => (opts.previous?.savePassword ? { passwordHash } : {})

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
        ? { path: 'organizationName', code: 'required', message: 'Required.', userMessage: texts.organizationRequired }
        : organizationName.length > 100
          ? {
              path: 'organizationName',
              code: 'too_long',
              message: 'Must be at most 100 characters.',
              userMessage: texts.organizationTooLong,
            }
          : null,
      chosen
        ? null
        : {
            path: 'signInPolicy',
            code: 'not_allowed',
            message: 'This server does not offer this policy.',
            userMessage: texts.policyNotAllowed,
          },
      usernameProblem(username, texts),
      passwordProblem(body.password, names(username), texts),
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
    return complete(request, account, 'password', { record: false })
  }

  /**
   * **세션을 만드는 곳은 여기뿐이다.** 비밀번호만으로 들어올 수 없는 계정이면 무엇을 확인했는지 보고 스스로 거절한다.
   * 부르는 쪽이 판단을 빠뜨려도 비밀번호만으로 열리지 않는다. 확인한 것이 그사이 바뀌었으면 null.
   */
  async function openSession(
    request: AuthRequest,
    account: store.AccountRow,
    proof: Proof,
    { confirmedAt = new Date(), ...basis }: Basis & { confirmedAt?: Date | null } = {},
  ): Promise<string[] | null> {
    const secondFactor = proof === 'totp' || proof === 'recovery_code' || proof === 'passkey'
    if (second.needs(account) && !secondFactor) throw new Error(`${proof}만으로는 세션을 만들 수 없는 계정입니다.`)
    const { id, cookies } = await engine.issueSession(account.id, clientOf(request), { secondFactor, confirmedAt })
    // 앞에서 본 뒤에 막혔거나 바뀌었을 수 있다. 막는 쪽은 저장한 다음, 바꾸는 쪽은 계정을 잠근 다음 세션을 지운다.
    // 그래서 만든 다음 한 번 더 보면 어느 쪽이 먼저여도 남지 않는다.
    try {
      await assertNotBlocked(account)
      if (await stillStands(request, account, proof, basis)) return cookies
    } catch (e) {
      await store.deleteSession(pool, id)
      throw e
    }
    await store.deleteSession(pool, id)
    return null
  }

  /** 세션을 만들기 전에 확인한 것이 지금도 맞는가. 바꾸는 중이면 끝날 때까지 기다린다. */
  async function stillStands(
    request: AuthRequest,
    account: store.AccountRow,
    proof: Proof,
    { passkeyId, totpSince, withoutPassword }: Basis,
  ): Promise<boolean> {
    await store.waitForChanges(pool, account.id)
    if (proof === 'previous_cookie') return Boolean(await opts.previous?.sessions?.find(request))
    if (passkeyId !== undefined && !(await second.hasPasskey(account.id, passkeyId))) return false
    if (totpSince && (await store.findTotp(pool, account.id))?.createdAt.getTime() !== totpSince.getTime()) return false
    return withoutPassword === true || (await store.findById(pool, account.id))?.passwordHash === account.passwordHash
  }

  /** 로그인을 끝낸다. 세션과, 이 브라우저를 알아보는 표시는 여기서만 나간다. */
  async function complete(
    request: AuthRequest,
    account: store.AccountRow,
    proof: Exclude<Proof, 'previous_cookie'>,
    { body, record = true, throughBrowser, outdated, ...basis }: Completion = {},
  ): Promise<AuthResponse> {
    const how = { method: proof, throughBrowser }
    let cookies: string[] | null
    try {
      cookies = await openSession(request, account, proof, basis)
    } catch (e) {
      if (isBlocked(e)) await emitBlocked(request, account, how)
      throw e
    }
    if (!cookies) {
      await emit('auth.login_failed', { id: account.id, username: account.username }, request, { outcome: 'failure', ...how })
      throw (outdated ?? (proof === 'password' ? invalidCredentials : second.signInExpired))()
    }
    if (record) await emit('auth.login_succeeded', { id: account.id, username: account.username }, request, how)
    const left = account.secondFactor ? { recoveryCodesLeft: await store.countRecoveryCodes(pool, account.id) } : {}
    return {
      status: 200,
      headers: NO_STORE,
      cookies: [...cookies, rememberBrowser(account.id), ...second.clearStep(request)],
      body: { status: 'signed_in', user: userOf(account), ...left, ...body },
    }
  }

  /** 비밀번호를 맞힌 사람. 틀리면 세고 던진다. 그것만으로 들어올 수 있는지는 부르는 쪽이 `second.needs`로 본다. */
  async function checkSignIn(request: AuthRequest, written: string | undefined, password: string): Promise<store.AccountRow> {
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
    await admit(request, account, { method: 'password' })
    await instanceState({ fresh: true }) // 명령이 방금 바꿨거나, 서버가 막 떠서 아직 읽지 않았을 수 있다.
    return account
  }

  async function signIn(request: AuthRequest): Promise<AuthResponse> {
    assertSafeTransport(request)
    const { login, password } = parse(z.object({ login: text.optional(), password: text }), request.body)
    const account = await checkSignIn(request, login, password)
    return second.needs(account) ? second.nextStep(request, account) : complete(request, account, 'password')
  }

  async function passwordAlone(request: AuthRequest, input: { login?: string; password: string }): Promise<SessionUser> {
    assertNotPlain(request)
    const { login, password } = parse(z.object({ login: text.optional(), password: text }), input)
    const account = await checkSignIn(request, login, password)
    const user = { id: account.id, username: account.username }
    if (second.needs(account)) {
      await emit('auth.mfa_requested', user, request)
      const reason = (await second.isEnrolled(account)) ? 'second_factor_required' : 'second_factor_setup_required'
      throw problems.permissionDenied({ reason, detail: 'The password alone is not enough for this account.' })
    }
    await emit('auth.login_succeeded', user, request, { method: 'password' })
    return userOf(account)
  }

  /** 옛 쿠키 하나로 동시에 온 요청들이 세션을 하나씩 만들지 않게 한다. */
  const adopting = new Map<string, Promise<WithCookies<StoredSession | null>>>()

  /** 옛 쿠키만으로 들어올 수 있는 사람. 옛 로그인은 2단계 인증을 묻지 않았다. 필요한 사람은 다시 로그인한다. */
  async function previousPerson(request: AuthRequest): Promise<store.AccountRow | null> {
    const userId = await opts.previous?.sessions?.find(request)
    const account = userId ? await store.findById(pool, userId) : null
    if (!account) return null
    await instanceState({ fresh: true }) // `signIn`과 같은 까닭.
    return second.needs(account) || (await opts.blockSignIn?.({ id: account.id, username: account.username })) ? null : account
  }

  async function adoptSession(request: AuthRequest): Promise<WithCookies<StoredSession | null>> {
    const nobody = { value: null, cookies: [] }
    const account = await previousPerson(request)
    if (!account) return nobody
    let cookies: string[] | null
    try {
      cookies = await openSession(request, account, 'previous_cookie', { confirmedAt: null })
    } catch (e) {
      if (isBlocked(e)) return nobody
      throw e
    }
    if (!cookies) return nobody
    const { value } = await engine.readSession({ ...clientOf(request), cookie: cookieHeader(cookies) })
    return { value, cookies: [...cookies, rememberBrowser(account.id)] }
  }

  /**
   * 만드는 곳뿐 아니라 읽는 곳에서도 본다. 앞 버전으로 되돌린 동안이나 방식을 바꾸는 순간에 비밀번호만으로 만들어진 세션이 살아남지 않게 한다.
   * 바꾸면 `store.liveSessions`의 질의도 함께 바꾼다.
   */
  const opens = ({ secondFactor, needsSecondFactor }: StoredSession) => secondFactor || !(needsSecondFactor || requiresSecondFactor())

  async function currentSession(request: AuthRequest): Promise<WithCookies<StoredSession | null>> {
    const client = clientOf(request)
    const found = await engine.readSession(client)
    await instanceState()
    if (found.value && !opens(found.value)) return { value: null, cookies: [] }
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

  async function peekSession(request: AuthRequest): Promise<PeekedSession | null> {
    const { value: session } = await engine.readSession(clientOf(request), { extend: false })
    await instanceState()
    if (session) {
      if (!opens(session)) return null
      assertSameOrigin(request)
      return { user: session.user, session: { id: session.id, expiresAt: session.expiresAt } }
    }
    const account = await previousPerson(request)
    if (!account) return null
    assertSameOrigin(request)
    return { user: userOf(account), session: null }
  }

  async function signOut(request: AuthRequest): Promise<AuthResponse> {
    assertSameOrigin(request)
    const { value } = await engine.readSession(clientOf(request))
    const cookies = [...(await engine.signOut(clientOf(request))), ...((await opts.previous?.sessions?.revoke(request)) ?? [])]
    if (value) {
      await sessionsEnded([value.id])
      await emit('auth.logged_out', value.user, request)
    }
    return { status: 204, headers: NO_STORE, cookies }
  }

  /**
   * 새 비밀번호를 저장하고 세션을 끊는다. 옮기는 동안에는 옛 표와 옛 세션까지 같은 트랜잭션이다. 끊은 세션을 돌려준다.
   * `known`은 앞 비밀번호를 확인한 사람이 바꿀 때 준다. 확인한 뒤에 다른 사람이 먼저 바꿨으면 덮어쓰지 않는다.
   */
  async function replacePassword(
    client: pg.ClientBase,
    userId: string,
    hash: string,
    known?: { account: store.AccountRow; keepSession: string },
  ): Promise<string[]> {
    const now = await store.lockToEndSessions(client, userId, known?.keepSession)
    if (known && now?.passwordHash !== known.account.passwordHash) throw invalidCredentials()
    await store.savePassword(client, userId, hash)
    const ended = await endSessions(client, userId, known?.keepSession)
    // 서비스의 표는 마지막에 쓴다. 그 줄을 쥔 채 세션을 지우면, 그 줄을 기다리는 저장과 서로 기다릴 수 있다.
    await opts.previous?.savePassword?.(client, { userId, hash })
    return ended
  }

  /**
   * 그 사람의 세션을 끊는다. `keep`은 남긴다. 끊은 번호를 돌려주므로 부르는 쪽이 커밋한 뒤 `sessionsEnded`로 알린다.
   * 계정을 잠근 뒤에 부른다(`store.lockToEndSessions`).
   */
  async function endSessions(client: pg.ClientBase, userId: string, keep?: string): Promise<string[]> {
    const ended = await store.deleteSessions(client, userId, keep)
    await opts.previous?.sessions?.revokeAll(client, userId)
    return ended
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
    const account = await checkPassword(request, session, currentPassword)
    const problem = passwordProblem(newPassword, names(user.username), texts)
    assertValid([problem && { ...problem, path: 'newPassword' }])
    const hash = await engine.passwords.hash(newPassword)
    const known = { account, keepSession: session.id }
    await sessionsEnded(await store.inTransaction(pool, (client) => replacePassword(client, user.id, hash, known)))
    await emit('auth.password_changed', { id: user.id, username: user.username }, request)
    return { status: 204, headers: NO_STORE, cookies }
  }

  async function proveRecovery(request: AuthRequest): Promise<{ hash: Buffer; link: store.RecoveryLink }> {
    assertSafeTransport(request)
    const hash = hashKey(parse(keyBody, request.body).key)
    const link = hash && (await store.findRecovery(pool, hash))
    if (!link) throw wrongKey(request, invalidRecoveryKey())
    await assertNotBlocked({ id: link.userId, username: link.username })
    return { hash, link }
  }

  async function recover(request: AuthRequest): Promise<AuthResponse> {
    const { hash: key, link } = await proveRecovery(request)
    const { password } = parse(z.object({ password: text }), request.body)
    assertValid([passwordProblem(password, names(link.username), texts)])
    const hash = await engine.passwords.hash(password)
    const ended = await store.inTransaction(pool, async (client) => {
      if (!(await store.consumeRecovery(client, key))) throw invalidRecoveryKey()
      const ended = await replacePassword(client, link.userId, hash)
      if (link.resetsSecondFactor) await second.reset(client, link.userId)
      return ended
    })
    await sessionsEnded(ended)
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
    texts,
    warn,
    assertSafeTransport,
    clientOf,
    browserOf,
    emit,
    authenticate,
    required: requiresSecondFactor,
    refreshPolicy: () => instanceState({ fresh: true }),
    admit,
    complete,
    checkPassword,
    endSessions,
    sessionsEnded,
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
    ...(opts.appSignIn
      ? createAppSignIn({ pool, authSecret: config.AUTH_SECRET, second, assertSafeTransport, emit, admit, complete, userOf })
      : []),
    ...(opts.connect
      ? createConnect({
          pool,
          publicUrl,
          authSecret: config.AUTH_SECRET,
          options: opts.connect as unknown as ConnectOptions,
          authenticate,
          assertSafeTransport,
          assertNotPlain,
          assertNotBlocked,
          isBlocked,
          assertConfirmed: second.assertConfirmed,
          epoch: second.epoch,
          userOf,
          emit,
        })
      : []),
  ]

  let warnedAboutProxy = false
  /** 믿지 않는 사설 주소가 `X-Forwarded-For`를 보내면 `TRUST_PROXY`를 빠뜨린 것이다. 모든 사람이 그 주소 하나로 보인다. */
  function watchProxy(request: AuthRequest): void {
    const { remoteAddress } = request
    if (warnedAboutProxy || !remoteAddress || request.headers['x-forwarded-for'] === undefined) return
    if (trusts(remoteAddress) || !isPrivateAddress(remoteAddress)) return
    warnedAboutProxy = true
    warn(texts.untrustedProxy(remoteAddress))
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

  const setupFirst = () => new CommandError(texts.setupFirst)
  const assertOwnPolicy = () => {
    if (cloud) throw new CommandError(texts.noPolicyInCloud)
  }

  const link = (page: 'setup' | 'recover', key: string) => `${publicUrl}/${page}#${key}`

  /** 새 키를 내고 계약의 글로 출력한다. 앞의 키는 무효가 된다. */
  async function printSetupKey(print: (line: string) => void, adopted: boolean): Promise<boolean> {
    const key = createKey()
    if (!(await store.saveSetupKey(pool, key.hash))) return false
    for (const line of [
      texts.setupNeeded(service.name, adopted),
      texts.openLink,
      '',
      `  ${link('setup', key.text)}`,
      '',
      texts.enterSetupKey(key.text),
      texts.newSetupKey(service.command),
    ]) {
      print(line)
    }
    return true
  }

  /** 명령에서만 부른다. 사람이 고칠 수 있는 오류는 메시지를 그대로 보인다. */
  async function requireAccount(username: string | undefined): Promise<store.AccountRow> {
    const account = username === undefined ? await store.findOnlyAccount(pool) : await store.findByLogin(pool, normalizeUsername(username))
    if (account) return account
    throw new CommandError(username === undefined ? texts.usernameNeeded : texts.noSuchAccount(username, service.command))
  }

  return {
    language,
    routes,
    gate,

    async authenticate(request) {
      const { value, cookies } = await authenticate(request)
      return { value: value && { id: value.id, expiresAt: value.expiresAt, user: value.user }, cookies }
    },

    passwordAlone,
    peekSession,

    async liveSessions(sessionIds) {
      const ids = sessionIds.filter((id) => UUID.test(id))
      return new Set(ids.length > 0 ? await store.liveSessions(pool, ids) : [])
    },

    holdSession: async (client, sessionId) => UUID.test(sessionId) && store.holdSession(client, sessionId),

    async endSessions(userId, { keep } = {}) {
      const ended = await store.inTransaction(pool, async (client) => {
        await store.lockToEndSessions(client, userId, keep)
        return endSessions(client, userId, keep)
      })
      await sessionsEnded(ended)
    },

    async createAccount(client, input) {
      if (opts.singleAccount) throw new Error('singleAccount인 서비스에는 계정을 더 만들 수 없습니다.')
      // 풀이 아니라 받은 연결로 읽는다. 연결을 쥔 채 하나를 더 기다리면, 동시에 가입하는 사람이 풀을 다 쥐고 서로 기다린다.
      if (!cloud && !(await store.readInstance(client)).completed) throw setupRequired()
      const email = input.email?.trim().toLowerCase() || null
      const hint = normalizeUsername(input.usernameHint ?? '')
      const source = hint !== '' && (email === null || !usernameProblem(hint)) ? hint : (email ?? '')
      const chosen = input.username === undefined ? null : normalizeUsername(input.username)
      const base = chosen ?? (source === '' ? '' : deriveUsername(source, new Set()))
      assertValid([
        base === ''
          ? { path: 'username', code: 'required', message: 'Required.', userMessage: texts.usernameRequired }
          : usernameProblem(base, texts),
        email !== null && !EMAIL.safeParse(email).success
          ? { path: 'email', code: 'invalid_format', message: 'Not an email address.', userMessage: texts.emailFormat }
          : null,
        passwordProblem(input.password, names(base), texts),
      ])
      const { role = 'user', emailVerified = false } = input
      const passwordHash = await engine.passwords.hash(input.password)
      // 숫자가 붙을 자리를 뺀 앞부분으로 찾는다.
      const used = chosen === null ? await store.usernamesLike(client, base.slice(0, 24)) : new Set<string>()
      for (;;) {
        const username = chosen ?? deriveUsername(source, used)
        const name = input.name?.trim() || username
        const made = await store.insertPerson(client, { username, name, email, emailVerified, role, passwordHash })
        if ('id' in made) {
          if (input.organizations) for (const to of input.organizations) await store.joinOrganization(client, made.id, to)
          else await store.joinDefaultOrganization(client, made.id, role === 'admin' ? 'admin' : 'member')
          return { id: made.id, username, ...hashForOldTables(passwordHash) }
        }
        if (made.taken === 'email' || chosen !== null) throw taken(made.taken)
        used.add(username) // 그사이 다른 사람이 가져갔다.
      }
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
      if (requiresSecondFactor() && !second.offered) warn(texts.requiredButNotOffered)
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
      if (cloud) throw new CommandError(texts.noSetupInCloud)
      const { adopted } = await instanceState()
      if (!(await printSetupKey(print, adopted))) throw new CommandError(texts.setupDone(service.command))
    },

    async createAdmin(input: { username: string; password: string; organizationName?: string }): Promise<void> {
      const username = normalizeUsername(input.username)
      assertValid([usernameProblem(username, texts), passwordProblem(input.password, names(username), texts)])
      const passwordHash = await engine.passwords.hash(input.password)
      const userId = await store.inTransaction(pool, async (client) => {
        const instance = cloud ? { completed: true } : await store.readInstance(client, { lock: true })
        if (opts.singleAccount && (await store.hasAccounts(client))) throw new CommandError(texts.onlyOneAccount)
        if (!instance.completed) {
          const organizationName = input.organizationName?.trim() || service.name
          return finishSetup(client, { username, passwordHash, organizationName, policy: 'password', options: defaultAnswers() })
        }
        const id = await store.insertAccount(client, { username, role: 'admin', passwordHash })
        if (!id) throw taken('username')
        const joined = await store.joinDefaultOrganization(client, id, 'admin')
        const where = joined ? { orgId: DEFAULT_ORG_ID, organizationRole: 'admin' as const } : { orgId: null, organizationRole: null }
        await opts.saveAccount?.(client, { id, username, role: 'admin', ...where, ...hashForOldTables(passwordHash) })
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
      if (next === REQUIRED && !second.offered) throw new CommandError(texts.cannotRequire)
      const { before, ended } = await store.inTransaction(pool, async (client) => {
        const instance = await store.readInstance(client, { lock: true })
        if (!instance.completed) throw setupFirst()
        await store.setPolicy(client, next)
        return { before: instance.policy, ended: next === REQUIRED ? await second.requireOfEverybody(client) : [] }
      })
      remember(next)
      await sessionsEnded(ended)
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

    async revokeRecoveryLink(userId) {
      const revoked = await store.deleteRecovery(pool, userId)
      if (revoked) {
        const { id, username } = (await store.findById(pool, userId))!
        await emit('auth.recovery_link_revoked', { id, username })
      }
      return revoked
    },

    renewSecrets: second.renewSecrets,
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const EMAIL = z.email().max(254)

const userOf = ({ id, username, name, email, role }: store.AccountRow): SessionUser => ({
  id,
  username,
  name,
  email: realEmail(email),
  role,
})

const OPEN_PATHS: ReadonlySet<string> = new Set(['/health', '/ready', '/api/config'])

/** 방금 받은 `Set-Cookie`를 다음 요청의 `Cookie`로. */
const cookieHeader = (cookies: string[]) => cookies.map((c) => c.split(';', 1)[0]).join('; ')
