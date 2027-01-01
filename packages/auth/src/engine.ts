import { betterAuth } from 'better-auth'
import type { BetterAuthOptions } from 'better-auth'
import { APIError, createAuthEndpoint } from 'better-auth/api'
import { setSessionCookie } from 'better-auth/cookies'
import { hashPassword, verifyPassword } from 'better-auth/crypto'
import { PostgresDialect } from 'kysely'
import type pg from 'pg'
import { v7 as uuidv7 } from 'uuid'
import { z } from 'zod'
import type { PasswordFormat, Session, WithCookies } from './types.ts'

/**
 * Better Auth를 감싼 자리. 비밀번호 확인, 세션, 쿠키 서명만 쓴다. 처리기(`auth.handler`)는 열지 않고 함수로만 부른다.
 * 쓰지 않는 주소가 열려 있으면 그 기능의 취약점까지 안게 된다(ADR-0011 「`@sillplate/auth`」).
 * 2단계 인증과 패스키에도 그쪽 플러그인을 쓰지 않는다(ADR-0012 「Better Auth의 플러그인을 쓰지 않는다」).
 */

export type EngineOptions = {
  pool: pg.Pool
  publicUrl: string
  secret: string
  /** 쿠키 이름의 앞글자. 쿠키는 포트를 가리지 않아 서비스마다 달라야 한다. */
  cookiePrefix: string
  sessionDays?: number
  refreshAfterHours?: number
  /** 옛 꼴의 비밀번호. 주면 새로 정하는 것도 이 꼴로 만든다(앞 버전이 읽을 수 있게). */
  previousPassword?: PasswordFormat
}

export type StoredSession = Session & {
  /** 2단계 인증을 거쳐 만든 세션인가. */
  secondFactor: boolean
  confirmedAt: Date | null
  /** 이 계정은 비밀번호만으로 들어올 수 없다. */
  needsSecondFactor: boolean
}

/** 요청에서 온 것 가운데 세션에 쓰는 것. */
export type Client = { cookie?: string; userAgent?: string; address?: string }

const NO_EMAIL_DOMAIN = '@noemail.invalid'
/** Better Auth는 이메일을 필수로 둔다. 이메일이 없는 계정에 넣는 값이고 화면에는 보이지 않는다(ADR-0007 「계정 식별자」). */
export const placeholderEmail = (userId: string) => userId + NO_EMAIL_DOMAIN
/** 화면에 보일 이메일. */
export const realEmail = (email: string) => (email.endsWith(NO_EMAIL_DOMAIN) ? null : email)

// 세션에 적을 주소를 넘기는 머리말. 요청의 머리말은 옮기지 않으므로 바깥에서 꾸밀 수 없다.
const ADDRESS_HEADER = 'x-sillplate-address'

const DEFAULT_FORMAT = /^[0-9a-f]{32}:[0-9a-f]{128}$/

/** Better Auth의 이름 → `core` 표의 열. `migrations/0001_auth.sql`과 맞는지는 `test/schema.test.ts`가 본다. */
const TIMES = { createdAt: 'created_at', updatedAt: 'updated_at' }

export function createEngine(opts: EngineOptions) {
  const previous = opts.previousPassword
  const passwords: PasswordFormat = {
    hash: (password) => (previous ? previous.hash(password) : hashPassword(password)),
    verify: async (hash, password) => {
      if (DEFAULT_FORMAT.test(hash)) return verifyPassword({ hash, password })
      if (previous) return previous.verify(hash, password)
      // 틀린 비밀번호로 가리지 않는다. 가리면 옮기기에 `previous.password`를 빠뜨린 것이 모든 사람의 로그인 실패로만 보인다.
      throw new Error('알 수 없는 꼴의 비밀번호 해시입니다. 옛 꼴이면 previous.password로 확인하는 함수를 주세요.')
    },
  }

  const issueSession = createAuthEndpoint.serverOnly(
    { method: 'POST', body: z.object({ userId: z.string(), secondFactor: z.boolean(), confirmedAt: z.date().nullable() }) },
    async (ctx): Promise<{ id: string }> => {
      const user = await ctx.context.internalAdapter.findUserById(ctx.body.userId)
      if (!user) throw new Error('세션을 만들 계정이 없습니다.')
      const { secondFactor, confirmedAt } = ctx.body
      const session = await ctx.context.internalAdapter.createSession(user.id, false, { secondFactor, confirmedAt })
      await setSessionCookie(ctx, { session, user })
      return { id: session.id }
    },
  )

  const options = {
    baseURL: opts.publicUrl,
    // `secret`으로 주면 환경 변수 BETTER_AUTH_SECRETS가 이긴다.
    secrets: [{ version: 1, value: opts.secret }],
    database: { dialect: new PostgresDialect({ pool: opts.pool }), type: 'postgres', schemaName: 'core' },
    user: {
      fields: { emailVerified: 'email_verified', ...TIMES },
      additionalFields: {
        username: { type: 'string', required: true, input: false },
        role: { type: 'string', required: true, input: false },
        emailSignIn: { type: 'boolean', required: true, input: false, fieldName: 'email_sign_in' },
        secondFactor: { type: 'boolean', required: true, input: false, fieldName: 'second_factor' },
      },
    },
    session: {
      fields: { userId: 'user_id', expiresAt: 'expires_at', ipAddress: 'ip_address', userAgent: 'user_agent', ...TIMES },
      additionalFields: {
        secondFactor: { type: 'boolean', required: true, input: false, fieldName: 'second_factor' },
        confirmedAt: { type: 'date', required: false, input: false, fieldName: 'confirmed_at' },
      },
      expiresIn: (opts.sessionDays ?? 30) * 86_400,
      updateAge: (opts.refreshAfterHours ?? 24) * 3_600,
      // 켜면 끊은 세션이 쿠키에 남은 동안 살아 있다.
      cookieCache: { enabled: false },
    },
    account: {
      fields: {
        userId: 'user_id',
        providerId: 'provider_id',
        accountId: 'account_id',
        accessToken: 'access_token',
        refreshToken: 'refresh_token',
        idToken: 'id_token',
        accessTokenExpiresAt: 'access_token_expires_at',
        refreshTokenExpiresAt: 'refresh_token_expires_at',
        ...TIMES,
      },
    },
    verification: { fields: { expiresAt: 'expires_at', ...TIMES } },
    advanced: {
      cookiePrefix: opts.cookiePrefix,
      // 스키마는 core의 마이그레이션이 맞춘다. 켜 두면 첫 요청마다 DB의 표를 모두 읽고, 어긋나면 모든 요청이 실패한다.
      database: { generateId: () => uuidv7(), validateSchema: false },
      ipAddress: { ipAddressHeaders: [ADDRESS_HEADER] },
    },
    rateLimit: { enabled: false },
    telemetry: { enabled: false },
    // 오류는 던져진 것을 어댑터가 기록한다. 여기서 쓰면 틀린 비밀번호마다 한 줄이 남는다.
    logger: { disabled: true },
    plugins: [{ id: 'sillplate', endpoints: { issueSession } }],
  } satisfies BetterAuthOptions
  const auth = betterAuth(options)

  const headersOf = ({ cookie, userAgent, address }: Client, withCookie: boolean) => {
    const headers = new Headers()
    if (withCookie && cookie) headers.set('cookie', cookie)
    if (userAgent) headers.set('user-agent', userAgent)
    if (address) headers.set(ADDRESS_HEADER, address)
    return headers
  }

  return {
    options,
    passwords,

    /** `hash`가 null이어도(없는 계정) 있는 계정과 같은 만큼 일한다. */
    async verifyPassword(hash: string | null, password: string): Promise<boolean> {
      if (hash !== null) return passwords.verify(hash, password)
      await passwords.hash(password)
      return false
    },

    /** 세션을 만든다. 누구에게 만들어도 되는지는 보지 않는다. **`auth.ts`의 `openSession`만 부른다.** */
    async issueSession(
      userId: string,
      client: Client,
      proven: { secondFactor: boolean; confirmedAt: Date | null },
    ): Promise<{ id: string; cookies: string[] }> {
      const { headers, response } = await auth.api.issueSession({
        body: { userId, ...proven },
        headers: headersOf(client, false),
        returnHeaders: true,
      })
      return { id: response.id, cookies: headers.getSetCookie() }
    },

    /**
     * 서명한 쿠키의 세션. 기간을 늘릴 때가 되면 `cookies`에 새 쿠키가 온다.
     * 쿠키를 실을 수 없는 자리에서는 `extend: false`를 준다. 세션만 늘리면 브라우저의 쿠키가 먼저 끝난다.
     */
    async readSession(client: Client, { extend = true }: { extend?: boolean } = {}): Promise<WithCookies<StoredSession | null>> {
      try {
        const { headers, response } = await auth.api.getSession({
          headers: headersOf(client, true),
          query: { disableRefresh: !extend },
          returnHeaders: true,
        })
        const cookies = headers.getSetCookie()
        if (!response) return { value: null, cookies }
        const { session, user } = response
        const { id, username, name } = user
        return {
          value: {
            id: session.id,
            expiresAt: session.expiresAt,
            user: { id, username, name, email: realEmail(user.email), role: user.role === 'admin' ? 'admin' : 'user' },
            secondFactor: session.secondFactor,
            confirmedAt: session.confirmedAt ?? null,
            needsSecondFactor: user.secondFactor,
          },
          cookies,
        }
      } catch (e) {
        throw unwrap(e)
      }
    },

    async signOut(client: Client): Promise<string[]> {
      const { headers } = await auth.api.signOut({ headers: headersOf(client, true), returnHeaders: true })
      return headers.getSetCookie()
    },
  }
}

export type Engine = ReturnType<typeof createEngine>

/** DB 오류를 APIError로 감싼 것이면 원래 오류를 꺼낸다. 서비스의 `mapError`가 503으로 옮길 수 있게 한다. */
function unwrap(e: unknown): unknown {
  return e instanceof APIError && e.statusCode >= 500 && e.cause ? e.cause : e
}
