import { createHash } from 'node:crypto'
import { createSecretBox, parseKeyring, SecretBoxError } from '@sillplate/config'
import { problems } from '@sillplate/http'
import type pg from 'pg'
import { z } from 'zod'
import type { AuthEvent, AuthResponse, AuthRoute, Completion, SecretsReport } from './auth.ts'
import { CommandError } from './command-error.ts'
import type { FactorMethod, SecondFactorMethod, SecurityOverview, SignInPolicy } from './contract.ts'
import type { Client, StoredSession } from './engine.ts'
import { createRecoveryCode, hashRecoveryCode } from './key.ts'
import { CodeLimiter } from './limits.ts'
import { passkeyCeremonies } from './passkey.ts'
import { assertValid, NO_STORE, parse, text, tooMany, unauthenticated } from './problem.ts'
import { readCookie } from './request.ts'
import type { AuthRequest } from './request.ts'
import * as store from './store.ts'
import type { Texts } from './texts.ts'
import { tickets } from './ticket.ts'
import { base32, createTotpSecret, otpauthUri, verifyTotp } from './totp.ts'
import type { SecondFactorOptions, WithCookies } from './types.ts'

/** 비밀번호를 맞힌 뒤 다음 단계까지의 시간. 인증 앱을 새로 설치할 틈이다. */
const STEP_MS = 15 * 60_000
const SETUP_MS = 30 * 60_000
const CHALLENGE_MS = 5 * 60_000
/** 보안 설정은 본인임을 확인한 지 이만큼 안에만 바꾼다. */
const CONFIRMED_MS = 10 * 60_000
const RECOVERY_CODES = 10
export const REQUIRED: SignInPolicy = 'password_and_second_factor'

/** 로그인한 것으로 본 근거. `password`와 `previous_cookie`는 2단계 인증이 필요한 계정을 열지 못한다. */
export type Proof = 'password' | 'previous_cookie' | SecondFactorMethod

type Deps = {
  pool: pg.Pool
  publicUrl: string
  serviceName: string
  authSecret: string
  cookie: { name: string; secure: boolean }
  options: SecondFactorOptions | undefined
  texts: Texts
  warn(message: string): void
  assertSafeTransport(request: AuthRequest): void
  clientOf(request: AuthRequest): Client
  /** 이 계정으로 전에 로그인한 브라우저의 표시. */
  browserOf(request: AuthRequest, userId: string): string | undefined
  emit(action: AuthEvent['action'], user: AuthEvent['user'], request?: AuthRequest, more?: Partial<AuthEvent>): Promise<void>
  /** 세션 쿠키로 로그인한 사람. 없으면 null. */
  authenticate(request: AuthRequest): Promise<WithCookies<StoredSession | null>>
  /** 모든 계정이 2단계 인증을 거쳐야 하는 서버인가. 10초까지 늦을 수 있다. */
  required(): boolean
  /** 로그인 방식을 지금 다시 읽는다. */
  refreshPolicy(): Promise<unknown>
  /** 서비스가 막은 계정이면 던진다. 비밀번호나 패스키로 그 사람임을 안 뒤에만 부른다. */
  admit(request: AuthRequest, account: { id: string; username: string }, more?: Partial<AuthEvent>): Promise<void>
  /** 세션을 만들고 로그인을 끝낸다. */
  complete(request: AuthRequest, account: store.AccountRow, proof: SecondFactorMethod, more?: Completion): Promise<AuthResponse>
  checkPassword(request: AuthRequest, session: StoredSession, password: string): Promise<store.AccountRow>
  /** 끊은 세션의 번호를 돌려준다. 커밋한 뒤 `sessionsEnded`에 준다. */
  endSessions(client: pg.ClientBase, userId: string, keep?: string): Promise<string[]>
  sessionsEnded(ids: string[]): Promise<void>
}

const invalidCode = () => unauthenticated('second_factor_invalid', 'The code is wrong or was already used.')
const invalidPasskey = (detail: string) => unauthenticated('passkey_invalid', detail)
const signInExpired = () => unauthenticated('sign_in_expired', 'Enter the password again.')
const setupExpired = () => unauthenticated('setup_expired', 'Start again.')
const lastFactor = () =>
  problems.conflict({ reason: 'last_second_factor', detail: 'This server requires a second factor. Add another one first.' })

/** 암호문을 잠근 키의 이름(ADR-0008의 암호문 형식 `sb1:<키>:…`). */
const keyOf = (sealed: string) => sealed.split(':')[1] ?? ''

const codeBody = z.object({ code: text.optional(), recoveryCode: text.optional() })
const ceremonyBody = z.object({ state: text, response: z.looseObject({ id: text }) })

export function createSecondFactor(deps: Deps) {
  const { pool, publicUrl, serviceName, options } = deps
  const offered = options !== undefined
  const box = options ? createSecretBox(parseKeyring(options.encryptionKeys)) : null
  const signed = tickets(deps.authSecret)
  const codes = new CodeLimiter()
  const ceremonies = passkeyCeremonies(publicUrl, serviceName)
  const { rpId } = ceremonies
  const addable: FactorMethod[] = offered ? ['totp', ...(ceremonies.usable ? (['passkey'] as const) : [])] : []

  /** 비밀번호를 바꾸면 달라지는 이름. 앞 단계의 표와 틀린 횟수가 옛 비밀번호와 함께 끝난다. */
  const epoch = (account: store.AccountRow) => createHash('sha256').update(`${account.id}\n${account.passwordHash}`).digest('base64url')
  const who = ({ id, username }: store.AccountRow) => ({ id, username })
  const needs = (account: store.AccountRow) => account.secondFactor || deps.required()

  const cookieLine = (value: string, seconds: number) =>
    `${deps.cookie.name}=${value}; Max-Age=${seconds}; Path=/api/auth; HttpOnly; SameSite=Strict${deps.cookie.secure ? '; Secure' : ''}`
  /** 로그인을 끝낸 응답에 싣는다. */
  const clearStep = (request: AuthRequest) => (readCookie(request, deps.cookie.name) === undefined ? [] : [cookieLine('', 0)])

  /** 그 계정이 가진 수단. */
  async function factorsOf(q: store.Queryable, userId: string) {
    const totp = await store.findTotp(q, userId)
    const passkeys = await store.listPasskeys(q, userId, rpId)
    return { totp, passkeys, any: totp !== null || passkeys.length > 0 }
  }

  /** 켜 둔 수단이 다른 주소의 패스키뿐이어도 등록한 것으로 본다. 아니면 비밀번호만으로 바꿔 치울 수 있게 된다. */
  const isEnrolled = async (account: store.AccountRow) => account.secondFactor || (await factorsOf(pool, account.id)).any

  /** 비밀번호가 맞았지만 그것만으로는 열 수 없는 사람에게 주는 답. 세션을 만들지 않는다. */
  async function nextStep(request: AuthRequest, account: store.AccountRow): Promise<AuthResponse> {
    const { totp, passkeys, any } = await factorsOf(pool, account.id)
    // 켜 둔 수단이 다른 주소의 패스키뿐이어도 새로 등록하게 하지 않는다. 비밀번호만으로 바꿔 치울 수 있게 된다.
    const enrolled = any || account.secondFactor
    const methods: SecondFactorMethod[] = []
    if (enrolled) {
      if (totp && box) methods.push('totp')
      if ((await store.countRecoveryCodes(pool, account.id)) > 0) methods.push('recovery_code')
      if (passkeys.length > 0) methods.push('passkey')
    }
    const ticket = signed.sign('step', { userId: account.id, epoch: epoch(account) }, STEP_MS)
    await deps.emit('auth.mfa_requested', who(account), request)
    return {
      status: 200,
      headers: NO_STORE,
      cookies: [cookieLine(ticket, STEP_MS / 1000)],
      body: enrolled ? { status: 'second_factor_required', methods } : { status: 'second_factor_setup_required', methods: addable },
    }
  }

  /** 비밀번호를 방금 맞힌 사람. 그사이 비밀번호가 바뀌었으면 null. */
  async function readStep(request: AuthRequest): Promise<store.AccountRow | null> {
    const ticket = signed.read('step', readCookie(request, deps.cookie.name))
    const account = ticket && (await store.findById(pool, ticket.userId!))
    return account && epoch(account) === ticket.epoch ? account : null
  }

  let warnedAboutKey = false
  /** 맞으면 그 인증 앱을 등록한 때. 틀리면 null. */
  async function checkTotp(account: store.AccountRow, code: string): Promise<Date | null> {
    const totp = box && (await store.findTotp(pool, account.id))
    if (!totp) return null
    const secret = unseal(totp.secret, `totp:${account.id}`)
    if (secret === null) {
      if (!warnedAboutKey) deps.warn(deps.texts.totpUnreadable)
      warnedAboutKey = true
      return null
    }
    const step = verifyTotp(Buffer.from(secret, 'base64'), code)
    return step !== null && (await store.useTotpStep(pool, account.id, step)) ? totp.createdAt : null
  }

  /** 틀리면 세고 던진다. 맞는 복구 코드는 한도를 넘어도 통한다. 75비트라 횟수를 막지 않아도 맞힐 수 없다. */
  async function proveCode(
    request: AuthRequest,
    account: store.AccountRow,
    given: z.output<typeof codeBody>,
  ): Promise<{ method: SecondFactorMethod; totpSince?: Date }> {
    const { code, recoveryCode } = given
    if ((code === undefined) === (recoveryCode === undefined)) {
      assertValid([{ path: 'code', code: 'required', message: 'Send exactly one of code and recoveryCode.' }])
    }
    const hash = recoveryCode === undefined ? null : hashRecoveryCode(recoveryCode)
    if (hash && (await store.consumeRecoveryCode(pool, account.id, hash))) return { method: 'recovery_code' }
    const attempt = codes.begin({
      account: epoch(account),
      address: deps.clientOf(request).address,
      browser: deps.browserOf(request, account.id),
    })
    if (!attempt.ok) throw tooMany(attempt.retryAfterMs)
    try {
      const totpSince = code === undefined ? null : await checkTotp(account, code)
      if (totpSince) {
        attempt.release()
        return { method: 'totp', totpSince }
      }
    } catch (e) {
      attempt.release() // 견주지 못한 것은 맞혀 본 것이 아니다.
      throw e
    }
    await deps.emit('auth.mfa_failed', who(account), request, { outcome: 'failure' })
    throw invalidCode()
  }

  /** 누구에게나 같은 답이다. `bound`는 이 서명을 쓸 자리다. 없으면 이 브라우저의 로그인과 본인 확인이다. */
  async function askPasskey(bound?: string): Promise<{ options: unknown; state: string }> {
    const creation = await ceremonies.signInOptions()
    const data = { challenge: creation.challenge, ...(bound === undefined ? {} : { bound }) }
    return { options: creation, state: signed.sign('passkey-sign-in', data, CHALLENGE_MS) }
  }

  /** 다른 자리에 쓰려고 받은 서명은 받지 않는다. */
  async function provePasskey(body: unknown, bound?: string): Promise<store.PasskeyRow> {
    const { state, response } = parse(ceremonyBody, body)
    const ticket = signed.read('passkey-sign-in', state)
    if (!ticket || ticket.bound !== bound) throw setupExpired()
    const key = await store.findPasskey(pool, response.id, rpId)
    if (!key) throw invalidPasskey('The passkey is not registered here.')
    let counter: number
    try {
      counter = await ceremonies.verifySignIn(response, ticket.challenge!, key)
    } catch (e) {
      throw invalidPasskey(e instanceof Error ? e.message : 'The signature could not be verified.')
    }
    await store.inTransaction(pool, async (client) => {
      if (!(await store.useChallenge(client, ticket.challenge!, CHALLENGE_MS))) throw invalidPasskey('The signature was already used.')
      await store.touchPasskey(client, key.id, counter)
    })
    return key
  }

  async function secondStep(request: AuthRequest): Promise<AuthResponse> {
    deps.assertSafeTransport(request)
    const account = await readStep(request)
    if (!account) throw signInExpired()
    await deps.admit(request, account) // 코드를 견주기 전에 본다. 막힌 사람의 복구 코드를 쓰지 않는다.
    const { method, totpSince } = await proveCode(request, account, parse(codeBody, request.body))
    return deps.complete(request, account, method, { totpSince })
  }

  async function passkeySignIn(request: AuthRequest): Promise<AuthResponse> {
    deps.assertSafeTransport(request)
    let key: store.PasskeyRow
    try {
      key = await provePasskey(request.body)
    } catch (e) {
      await deps.emit('auth.login_failed', null, request, { outcome: 'failure', method: 'passkey' })
      throw e
    }
    const account = (await store.findById(pool, key.userId))!
    await deps.admit(request, account, { method: 'passkey' })
    const outdated = () => invalidPasskey('The passkey is not registered here.')
    return deps.complete(request, account, 'passkey', { passkeyId: key.id, withoutPassword: true, outdated })
  }

  const isConfirmed = ({ confirmedAt }: StoredSession) => confirmedAt !== null && Date.now() - confirmedAt.getTime() < CONFIRMED_MS

  function assertConfirmed(session: StoredSession): void {
    if (isConfirmed(session)) return
    throw problems.permissionDenied({ reason: 'confirmation_required', detail: 'Confirm who you are first: POST /api/auth/confirm.' })
  }

  /** 보안 설정을 바꿀 수 있는 사람. 로그인한 지 오래됐으면 다시 확인하게 한다. */
  async function requireConfirmed(request: AuthRequest) {
    const { value: session, cookies } = await deps.authenticate(request)
    if (!session) throw problems.unauthenticated()
    deps.assertSafeTransport(request)
    assertConfirmed(session)
    return { session, cookies, userId: session.user.id }
  }

  /**
   * 수단을 더할 수 있는 사람. 확인된 세션이거나, 필수인 서버에서 비밀번호를 맞혔지만 아직 아무것도 없는 사람이다.
   * 이미 있으면 비밀번호만으로는 더하지 못한다. 더할 수 있으면 비밀번호를 아는 남이 자기 것을 더해 들어온다.
   */
  async function whoMayAdd(request: AuthRequest) {
    if ((await deps.authenticate(request)).value) return requireConfirmed(request)
    await deps.refreshPolicy()
    const account = await readStep(request)
    if (!account || !deps.required() || !(await mayEnroll(pool, account))) throw problems.unauthenticated()
    deps.assertSafeTransport(request)
    await deps.admit(request, account)
    return { session: null, cookies: [] as string[], userId: account.id, passwordHash: account.passwordHash }
  }

  const mayEnroll = async (q: store.Queryable, account: store.AccountRow) => !account.secondFactor && !(await factorsOf(q, account.id)).any

  /**
   * 수단을 더한다. 비밀번호만으로 들어오던 계정이 여기서 바뀌면 복구 코드를 만들어 돌려준다.
   * `turnsOn`은 이 수단을 더하면 2단계 인증이 켜지는지다. 비밀번호만 쓰는 서버의 패스키는 켜지 않는다(ADR-0012).
   */
  async function add(
    request: AuthRequest,
    actor: Awaited<ReturnType<typeof whoMayAdd>>,
    method: FactorMethod,
    save: (client: pg.PoolClient) => Promise<void>,
  ): Promise<AuthResponse> {
    const { session, userId } = actor
    const { account, recoveryCodes, ended } = await store.inTransaction(pool, async (client) => {
      const required = (await store.holdPolicy(client)) === REQUIRED
      const turnsOn = method === 'totp' || required
      if (turnsOn) await store.lockSessions(client, userId, session?.id)
      const locked = await store.findById(client, userId, { lock: true })
      // 등록 화면을 연 뒤에 다른 사람이 먼저 등록했을 수 있다.
      if (!locked || (!session && !(required && (await mayEnroll(client, locked))))) throw problems.unauthenticated()
      if (!actor.session && locked.passwordHash !== actor.passwordHash) throw signInExpired()
      await save(client)
      if (!turnsOn) return { account: locked, recoveryCodes: null, ended: [] }
      const fresh = locked.secondFactor ? null : Array.from({ length: RECOVERY_CODES }, createRecoveryCode)
      if (fresh) {
        await store.setSecondFactor(client, userId, true)
        await store.replaceRecoveryCodes(
          client,
          userId,
          fresh.map((c) => c.hash),
        )
      }
      // 켜거나 바꾸기 전에 만든 세션은 이 수단을 거치지 않았다.
      const ended = fresh || method === 'totp' ? await deps.endSessions(client, userId, session?.id) : []
      if (session) await store.markSecondFactor(client, session.id)
      return { account: { ...locked, secondFactor: true }, recoveryCodes: fresh?.map((c) => c.text) ?? null, ended }
    })
    await deps.sessionsEnded(ended)
    await deps.emit(method === 'totp' ? 'auth.mfa_enrolled' : 'auth.passkey_added', who(account), request)
    if (!session) return deps.complete(request, account, method, { body: { recoveryCodes } })
    return { status: 200, headers: NO_STORE, cookies: actor.cookies, body: { status: 'signed_in', user: session.user, recoveryCodes } }
  }

  /** 수단을 뺀다. 필수인 서버에서는 마지막 것을 빼지 못한다. */
  async function remove(
    request: AuthRequest,
    method: FactorMethod,
    drop: (client: pg.PoolClient, userId: string) => Promise<boolean>,
  ): Promise<AuthResponse> {
    const { session, cookies, userId } = await requireConfirmed(request)
    const ended = await store.inTransaction(pool, async (client) => {
      const required = (await store.holdPolicy(client)) === REQUIRED
      await store.lockSessions(client, userId, session.id)
      const account = (await store.findById(client, userId, { lock: true }))!
      if (!(await drop(client, userId))) throw problems.notFound()
      const { any } = await factorsOf(client, userId)
      if (required && !any) throw lastFactor()
      // 하나라도 남으면 켜진 채로 둔다. 둘 가운데 하나를 뺐을 뿐인데 말없이 비밀번호만으로 열리면 안 된다.
      if (account.secondFactor && !any) {
        await store.setSecondFactor(client, userId, false)
        await store.replaceRecoveryCodes(client, userId, [])
      }
      // 잃어버린 기기라 빼는 것일 수 있다. 그 기기에서 로그인한 세션도 끊는다.
      return deps.endSessions(client, userId, session.id)
    })
    await deps.sessionsEnded(ended)
    await deps.emit(method === 'totp' ? 'auth.mfa_removed' : 'auth.passkey_removed', session.user, request)
    return { status: 204, headers: NO_STORE, cookies }
  }

  async function setupTotp(request: AuthRequest): Promise<AuthResponse> {
    const { userId, cookies } = await whoMayAdd(request)
    const account = (await store.findById(pool, userId))!
    const secret = createTotpSecret()
    const expires = Date.now() + SETUP_MS
    return {
      status: 200,
      headers: NO_STORE,
      cookies,
      body: {
        secret: base32(secret),
        uri: otpauthUri(secret, { issuer: serviceName, account: `${account.username}@${rpId}` }),
        state: box!.encrypt(JSON.stringify({ userId, secret: secret.toString('base64'), expires }), 'totp-setup'),
        expiresAt: new Date(expires),
      },
    }
  }

  function readTotpSetup(state: string, userId: string): Buffer {
    try {
      const setup = JSON.parse(box!.decrypt(state, 'totp-setup'))
      if (setup.userId === userId && setup.expires > Date.now()) return Buffer.from(setup.secret, 'base64')
    } catch (e) {
      if (!(e instanceof SecretBoxError)) throw e
    }
    throw setupExpired()
  }

  async function addTotp(request: AuthRequest): Promise<AuthResponse> {
    const actor = await whoMayAdd(request)
    const { state, code } = parse(z.object({ state: text, code: text }), request.body)
    const secret = readTotpSetup(state, actor.userId)
    const step = verifyTotp(secret, code)
    if (step === null) throw invalidCode()
    const sealed = box!.encrypt(secret.toString('base64'), `totp:${actor.userId}`)
    return add(request, actor, 'totp', (client) => store.saveTotp(client, actor.userId, sealed, step))
  }

  async function passkeyOptions(request: AuthRequest): Promise<AuthResponse> {
    const { userId, cookies } = await whoMayAdd(request)
    const account = (await store.findById(pool, userId))!
    const creation = await ceremonies.registrationOptions(account, await store.listPasskeys(pool, userId, rpId))
    const state = signed.sign('passkey-add', { userId, challenge: creation.challenge }, CHALLENGE_MS)
    return { status: 200, headers: NO_STORE, cookies, body: { options: creation, state } }
  }

  async function addPasskey(request: AuthRequest): Promise<AuthResponse> {
    const actor = await whoMayAdd(request)
    const body = parse(ceremonyBody.extend({ name: z.string().trim().min(1).max(100) }), request.body)
    const ticket = signed.read('passkey-add', body.state)
    if (ticket?.userId !== actor.userId) throw setupExpired()
    let key: Awaited<ReturnType<typeof ceremonies.verifyRegistration>>
    try {
      key = await ceremonies.verifyRegistration(body.response, ticket.challenge!)
    } catch (e) {
      throw invalidPasskey(e instanceof Error ? e.message : 'The registration could not be verified.')
    }
    return add(request, actor, 'passkey', async (client) => {
      if (!(await store.insertPasskey(client, { ...key, userId: actor.userId, rpId, name: body.name }))) {
        throw problems.conflict({ reason: 'passkey_taken', detail: 'This passkey is already registered.' })
      }
    })
  }

  /** 오래된 세션에서 본인임을 다시 확인한다. 패스키 하나, 또는 비밀번호와(켰으면) 코드다. */
  async function confirm(request: AuthRequest): Promise<AuthResponse> {
    const { value: session, cookies } = await deps.authenticate(request)
    if (!session) throw problems.unauthenticated()
    deps.assertSafeTransport(request)
    const { passkey, password, ...given } = parse(
      codeBody.extend({ password: text.optional(), passkey: z.unknown().optional() }),
      request.body,
    )
    if (passkey !== undefined) {
      if ((await provePasskey(passkey)).userId !== session.user.id) throw invalidPasskey('The passkey belongs to another account.')
    } else {
      if (password === undefined) assertValid([{ path: 'password', code: 'required', message: 'Required.' }])
      const account = await deps.checkPassword(request, session, password!)
      if (needs(account)) await proveCode(request, account, given)
    }
    await store.confirmSession(pool, session.id, new Date())
    return { status: 204, headers: NO_STORE, cookies }
  }

  async function newRecoveryCodes(request: AuthRequest): Promise<AuthResponse> {
    const { session, cookies, userId } = await requireConfirmed(request)
    const fresh = Array.from({ length: RECOVERY_CODES }, createRecoveryCode)
    await store.inTransaction(pool, async (client) => {
      const account = await store.findById(client, userId, { lock: true })
      if (!account?.secondFactor) throw problems.conflict({ reason: 'second_factor_off', detail: 'Turn on a second factor first.' })
      await store.replaceRecoveryCodes(
        client,
        userId,
        fresh.map((c) => c.hash),
      )
    })
    await deps.emit('auth.recovery_codes_replaced', session.user, request)
    return { status: 200, headers: NO_STORE, cookies, body: { recoveryCodes: fresh.map((c) => c.text) } }
  }

  async function overview(request: AuthRequest): Promise<AuthResponse> {
    const { value: session, cookies } = await deps.authenticate(request)
    if (!session) throw problems.unauthenticated()
    const { totp, passkeys } = await factorsOf(pool, session.user.id)
    const enabled = (await store.findById(pool, session.user.id))?.secondFactor === true
    const body: SecurityOverview<Date> = {
      required: deps.required(),
      enabled,
      confirmed: isConfirmed(session),
      addable,
      totp: totp && { createdAt: totp.createdAt },
      recoveryCodesLeft: await store.countRecoveryCodes(pool, session.user.id),
      passkeys: passkeys.map(({ id, name, createdAt, lastUsedAt }) => ({ id, name, createdAt, lastUsedAt })),
    }
    return { status: 200, headers: NO_STORE, cookies, body }
  }

  async function renewSecrets(): Promise<SecretsReport> {
    if (!box || !options) throw new CommandError(deps.texts.nothingSealed)
    const { primaryId, keys } = parseKeyring(options.encryptionKeys)
    const unreadable: SecretsReport['unreadable'] = []
    let renewed = 0

    /** 그 사람의 값을 첫 키로 옮긴다. 읽는 사이 새로 등록했으면 그것을 다시 읽어 옮긴다. */
    async function renew(row: store.SealedSecret): Promise<void> {
      const aad = `totp:${row.userId}`
      for (let now: store.SealedSecret | undefined = row; now; [now] = await store.listTotpSecrets(pool, row.userId)) {
        const secret = unseal(now.secret, aad)
        if (secret === null) {
          unreadable.push({ username: now.username, key: keyOf(now.secret) })
          return
        }
        if (!box!.needsRotation(now.secret)) return
        if (await store.resealTotp(pool, now, box!.encrypt(secret, aad))) {
          renewed++
          return
        }
      }
    }
    // 하나씩 저장한다. 중간에 멈춰도 옮긴 것은 남고, 두 키가 모두 있는 동안에는 로그인이 된다.
    for (const row of await store.listTotpSecrets(pool)) await renew(row)

    // 마지막에 다시 센다. 옛 설정으로 도는 서버가 그사이 옛 키로 저장한 것까지 드러난다.
    const left: Record<string, number> = {}
    for (const { secret } of await store.listTotpSecrets(pool)) {
      const key = keyOf(secret)
      if (key !== primaryId) left[key] = (left[key] ?? 0) + 1
    }
    return { primaryKey: primaryId, renewed, left, unreadable, ...(keys.size === 1 ? { onlyKey: true as const } : {}) }
  }

  /** 풀 수 없으면 null. */
  function unseal(sealed: string, aad: string): string | null {
    try {
      return box!.decrypt(sealed, aad)
    } catch (e) {
      if (e instanceof SecretBoxError) return null
      throw e
    }
  }

  /** 수단을 더하는 주소는 화면을 갖춘 서비스만 연다. 확인하고 빼는 주소는 늘 연다. 더 권하지 않아도 이미 켠 사람이 있다. */
  const adding: AuthRoute[] = [
    { method: 'POST', path: '/api/auth/totp/setup', handle: setupTotp },
    { method: 'POST', path: '/api/auth/totp', handle: addTotp },
    { method: 'POST', path: '/api/auth/passkeys/options', handle: passkeyOptions },
    { method: 'POST', path: '/api/auth/passkeys', handle: addPasskey },
  ]
  const routes: AuthRoute[] = [
    { method: 'POST', path: '/api/auth/sign-in/second-factor', handle: secondStep },
    {
      method: 'POST',
      path: '/api/auth/passkeys/sign-in/options',
      handle: async (request) => {
        deps.assertSafeTransport(request)
        return { status: 200, headers: NO_STORE, cookies: [], body: await askPasskey() }
      },
    },
    { method: 'POST', path: '/api/auth/passkeys/sign-in', handle: passkeySignIn },
    { method: 'GET', path: '/api/auth/security', handle: overview },
    { method: 'POST', path: '/api/auth/confirm', handle: confirm },
    { method: 'POST', path: '/api/auth/recovery-codes', handle: newRecoveryCodes },
    { method: 'POST', path: '/api/auth/totp/remove', handle: (r) => remove(r, 'totp', store.deleteTotp) },
    {
      method: 'POST',
      path: '/api/auth/passkeys/remove',
      handle: (r) =>
        remove(r, 'passkey', async (client, userId) => {
          const { id } = parse(z.object({ id: z.uuid() }), r.body)
          return (await store.deletePasskeys(client, userId, id)) > 0
        }),
    },
    ...(offered ? adding : []),
  ]

  return {
    routes,
    offered,
    addable,
    needs,
    assertConfirmed,
    isEnrolled,
    nextStep,
    clearStep,
    askPasskey,
    provePasskey,
    epoch,
    signInExpired,
    hasPasskey: async (userId: string, id: string) => (await store.listPasskeys(pool, userId, rpId)).some((key) => key.id === id),
    /** 복구 링크가 2단계 인증까지 지울 때. 다음 로그인은 비밀번호만이거나, 필수인 서버면 새로 등록하는 자리다. */
    async reset(client: pg.ClientBase, userId: string): Promise<void> {
      await store.deleteTotp(client, userId)
      await store.deletePasskeys(client, userId)
      await store.replaceRecoveryCodes(client, userId, [])
      await store.setSecondFactor(client, userId, false)
    },
    /**
     * 필수로 바꾸는 트랜잭션에서. 패스키만 등록했던 계정을 켜고, 2단계 인증을 거치지 않은 세션을 끊는다. 끊은 번호를 돌려준다.
     * 그 계정의 복구 코드는 여기서 만들지 않는다. 본 사람이 없는 코드가 된다. 다음 로그인 때 본인에게 보인다.
     */
    async requireOfEverybody(client: pg.ClientBase): Promise<string[]> {
      await store.lockWeakSessions(client)
      await store.turnOnWithPasskeys(client, rpId)
      return store.deleteWeakSessions(client)
    },
    renewSecrets,
    /** 로그인 화면에 패스키 버튼을 둘지. 등록한 사람이 하나라도 있으면 보인다. */
    passkeysInUse: async () => ceremonies.usable && (await store.summarizePasskeys(pool, rpId)).here,
    /** 서버가 뜰 때 한 번. 주소를 바꿔 쓸 수 없게 된 패스키를 알린다. */
    async warnAboutMovedPasskeys(): Promise<void> {
      const { elsewhere } = await store.summarizePasskeys(pool, rpId)
      if (elsewhere > 0) deps.warn(deps.texts.passkeysMoved(elsewhere, rpId))
    },
  }
}
