import { mountCore } from '@sillplate/http/hono'
import { startPostgres } from '@sillplate/testing'
import { Hono } from 'hono'
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { Auth, AuthOptions } from '../src/auth.ts'
import { AuthError, createAuthClient, httpsAddress, looksLikeKey } from '../src/client.ts'
import type { AuthClientOptions, SetupInput } from '../src/client.ts'
import { startConnect } from '../src/connect-program.ts'
import { mountAuth } from '../src/hono.ts'
import { deviceName } from '../src/webauthn.ts'
import { browserCredentials, SoftwarePasskey } from './authenticator.ts'
import { authenticatorClock, jar, PASSWORD, PUBLIC_URL, rolesDatabase, SECOND_FACTOR, SETUP, startAuth } from './helpers.ts'
import type { TestDb } from './helpers.ts'

/** 실패한 것을 돌려준다. 성공하면 시험이 떨어진다. */
async function failure(work: Promise<unknown>): Promise<AuthError> {
  const e = await work.then(
    () => new Error('it succeeded'),
    (e: unknown) => e,
  )
  if (!(e instanceof AuthError)) throw e
  return e
}

const answering = (status: number, body: string, headers: Record<string, string> = {}) =>
  createAuthClient({ fetch: async () => new Response(body, { status, headers }) })

describe('the client and the routes of the server agree', () => {
  let server: Awaited<ReturnType<typeof startPostgres>>
  let open: TestDb[] = []
  beforeAll(async () => {
    server = await startPostgres()
  }, 180_000)
  afterEach(async () => {
    for (const db of open) await db.close()
    open = []
  })
  afterAll(async () => {
    await server?.stop()
  })

  /** 브라우저 하나. 쿠키를 들고 있고 같은 화면에서 보낸 머리말을 붙인다. */
  function browser(auth: Auth, more: AuthClientOptions = {}, watch: (path: string, body: unknown) => void = () => undefined) {
    const app = new Hono()
    mountCore(app, { publicConfig: async () => ({ publicUrl: PUBLIC_URL, ...(await auth.publicConfig()) }), readiness: [] })
    mountAuth(app, auth)
    let sets: string[][] = []
    const client = createAuthClient({
      ...more,
      fetch: async (input, init) => {
        watch(String(input), init?.body)
        const headers = new Headers(init?.headers)
        headers.set('origin', PUBLIC_URL)
        headers.set('cookie', jar(...sets))
        const response = await app.request(String(input), { ...init, headers })
        sets = [...sets, response.headers.getSetCookie()]
        return response
      },
    })
    return client
  }

  async function start(extra: Partial<AuthOptions> = {}) {
    const db = await rolesDatabase(server.url)
    open.push(db)
    return { db, ...(await startAuth(db, extra)) }
  }

  it('signs an app in through another browser, and the secret never leaves the app', async () => {
    const { auth, key } = await start({ secondFactor: SECOND_FACTOR, appSignIn: true })
    const passkey = new SoftwarePasskey(PUBLIC_URL)
    const page = browser(auth, { credentials: browserCredentials(passkey) })
    await page.finishSetup({ key: key() }, SETUP as SetupInput)
    await page.addPasskey('Mac')
    await page.signOut()

    const sent: string[] = []
    const app = browser(auth, {}, (path, body) => sent.push(`${path} ${body}`))
    const asked = await app.startAppSignIn()
    expect(asked.expiresIn).toBe(300)
    const opened = await page.openAppSignIn(asked.request)
    expect(opened.expiresIn).toBeLessThanOrEqual(300)
    const approval = await opened.approve()
    expect(approval).toMatchObject({ tag: asked.tag, user: { username: 'owner.one' } })
    expect(await page.session()).toBeNull() // 승인한 브라우저는 로그인되지 않는다.

    expect(await failure(asked.finish('12345'))).toMatchObject({
      kind: 'app_code_invalid',
      message: '숫자가 올바르지 않습니다. 브라우저에 나온 숫자를 확인하세요.',
    })
    expect((await asked.finish(approval.code)).user.username).toBe('owner.one')
    expect((await app.session())?.username).toBe('owner.one')
    expect(await failure(asked.finish(approval.code))).toMatchObject({
      kind: 'app_sign_in_expired',
      message: '시간이 지나 만료되었습니다. 다시 시작하세요.',
    })
    expect((await failure(page.openAppSignIn(asked.request))).kind).toBe('app_sign_in_expired')

    // 비밀값은 마칠 때만 나가고, 받은 객체에서 읽을 수 없다.
    const verifier = JSON.parse(
      sent
        .find((line) => line.includes('/finish'))!
        .split(' ')
        .slice(1)
        .join(' '),
    ).verifier as string
    expect(sent.filter((line) => line.includes(verifier)).every((line) => line.startsWith('/api/auth/app-sign-in/finish '))).toBe(true)
    expect(JSON.stringify(asked)).not.toContain(verifier)
  })

  it('approves a program in the browser, and names what went wrong', async () => {
    const issue = async (_: unknown, { user }: { user: { username: string } }) => ({ token: `for ${user.username}` })
    const review = ({ name }: { name: string }) => ({ place: `here: ${name}` })
    const { auth, key } = await start({ connect: { issue, review } as AuthOptions['connect'] })
    const page = browser(auth)
    await page.finishSetup({ key: key() }, { ...SETUP, signInPolicy: 'password' })
    await auth.createAdmin({ username: 'second', password: PASSWORD })
    const app = new Hono()
    mountAuth(app, auth)
    const program = (returnTo?: string) =>
      startConnect<{ token: string }>({
        server: PUBLIC_URL,
        name: 'build-server',
        returnTo,
        fetch: async (input, init) => app.request(new URL(String(input)).pathname, init),
      })
    const linkOf = ({ url }: { url: string }) => new URL(url).hash.slice(1)

    const first = await program()
    const link = linkOf(first)
    expect((await failure(browser(auth).reviewConnect(link))).kind).toBe('unauthenticated')
    const shown = await page.reviewConnect(link)
    expect(shown).toMatchObject({
      status: 'waiting',
      name: 'build-server',
      code: null,
      details: { place: 'here: build-server' },
      expiresIn: 600,
    })
    const changed = await failure(page.approveConnect(link, '00000000-0000-4000-8000-000000000000'))
    expect(changed).toMatchObject({ kind: 'account_changed', status: 409 })
    expect(changed.message).toContain('계정이 변경되었습니다')
    const approval = await page.approveConnect(link, shown.user.id)
    expect(approval).toMatchObject({ returnTo: null, user: shown.user, expiresIn: 300 })
    expect(await first.finish(approval.code)).toMatchObject({ result: { token: 'for owner.one' } })
    expect((await page.reviewConnect(link)).status).toBe('connected')
    expect((await failure(page.approveConnect(link, shown.user.id))).kind).toBe('connect_expired')

    const second = await program('http://127.0.0.1:53121')
    expect((await page.reviewConnect(linkOf(second))).code).toBe(second.code)
    expect(await page.denyConnect(linkOf(second))).toEqual({ tag: second.tag, returnTo: 'http://127.0.0.1:53121' })
    expect((await failure(page.reviewConnect('not a link'))).kind).toBe('connect_expired')
  })

  it('cannot start an app sign-in where the browser has no cryptography', async () => {
    const { auth } = await start({ appSignIn: true })
    vi.stubGlobal('crypto', { ...crypto, subtle: undefined })
    onTestFinished(() => void vi.unstubAllGlobals())
    expect((await failure(browser(auth).startAppSignIn())).kind).toBe('passkey_unavailable')
  })

  it('from the first setup to the recovery', async () => {
    const { auth, key } = await start()
    const page = browser(auth)
    expect(await page.config()).toEqual({
      publicUrl: PUBLIC_URL,
      setup: { required: true, signInPolicies: ['password'], previousToken: false },
      methods: ['password'],
      secondFactors: [],
      singleAccount: false,
    })
    expect(await page.session()).toBeNull()

    expect((await failure(page.checkSetup({ key: 'AAAAA-AAAAA-AAAAA-AAAAA' }))).kind).toBe('setup_key_invalid')
    await page.checkSetup({ key: key() })
    const weak = await failure(page.finishSetup({ key: key() }, { ...SETUP, signInPolicy: 'password', username: 'x', password: 'short' }))
    expect(weak.kind).toBe('validation_failed')
    expect(weak.fields).toEqual({
      username: '사용자 이름은 3~32자여야 합니다. 영문 소문자, 숫자, _ . -만 사용하고 영문이나 숫자로 시작하세요.',
      password: '비밀번호는 12자 이상이어야 합니다.',
    })

    const input = { ...SETUP, signInPolicy: 'password' as const }
    expect(await page.finishSetup({ key: key() }, input)).toMatchObject({
      status: 'signed_in',
      user: { username: 'owner.one', role: 'admin', email: null },
    })
    expect(await page.session()).toMatchObject({ username: 'owner.one' })
    expect((await page.config()).setup).toEqual({ required: false })
    expect((await failure(page.finishSetup({ key: key() }, input))).kind).toBe('setup_completed')

    expect((await failure(page.changePassword({ currentPassword: 'wrong', newPassword: 'another good password' }))).kind).toBe(
      'invalid_credentials',
    )
    const short = await failure(page.changePassword({ currentPassword: PASSWORD, newPassword: 'short' }))
    expect(Object.keys(short.fields)).toEqual(['newPassword'])
    await page.changePassword({ currentPassword: PASSWORD, newPassword: 'another good password' })
    await page.signOut()
    expect(await page.session()).toBeNull()
    expect((await failure(page.changePassword({ currentPassword: 'a', newPassword: 'b' }))).kind).toBe('unauthenticated')

    expect((await failure(page.signIn({ login: 'owner.one', password: PASSWORD }))).kind).toBe('invalid_credentials')
    expect(await page.signIn({ login: 'Owner.One', password: 'another good password' })).toMatchObject({
      status: 'signed_in',
      user: { username: 'owner.one' },
    })

    const link = await auth.createRecoveryLink('owner.one')
    expect(await page.checkRecovery(link.key)).toMatchObject({ username: 'owner.one' })
    await page.recover(link.key, 'a third good password')
    expect(await page.session()).toBeNull()
    expect((await failure(page.recover(link.key, 'a fourth good password'))).kind).toBe('recovery_key_invalid')
  })

  it('names the old admin token when that is what was wrong', async () => {
    const { db } = await start()
    await db.owner.pool.query('UPDATE core.instance SET adopted_at = now()')
    const { auth } = await startAuth(db, { setup: { verifyPreviousToken: async (token) => token === 'right' } })
    const page = browser(auth)
    const wrong = await failure(page.finishSetup({ previousToken: 'wrong' }, { ...SETUP, signInPolicy: 'password' }))
    expect(wrong).toMatchObject({ kind: 'previous_token_invalid', status: 401 })
    expect(wrong.message).toContain('관리자 토큰이 올바르지 않습니다')
    expect((await failure(page.checkSetup({ key: 'AAAAA-AAAAA-AAAAA-AAAAA' }))).kind).toBe('setup_key_invalid')
    expect(await page.finishSetup({ previousToken: 'right' }, { ...SETUP, signInPolicy: 'password' })).toMatchObject({
      user: { role: 'admin' },
    })
  })

  it('through a second factor: the app, the recovery codes and a passkey', async () => {
    const clock = authenticatorClock()
    const { auth, key } = await start({ secondFactor: SECOND_FACTOR })
    const device = new SoftwarePasskey(PUBLIC_URL)
    const page = browser(auth, { credentials: browserCredentials(device) })
    const login = { login: 'owner.one', password: PASSWORD }

    const setup = await page.finishSetup({ key: key() }, { ...SETUP, signInPolicy: 'password_and_second_factor' })
    expect(setup).toEqual({ status: 'second_factor_setup_required', methods: ['totp', 'passkey'] })
    expect(await page.session()).toBeNull()
    const app = await page.startTotp()
    expect(app.uri).toContain(app.secret)
    expect((await failure(page.addTotp({ state: app.state, code: '000000' }))).kind).toBe('second_factor_invalid')
    const added = await page.addTotp({ state: app.state, code: clock.next(app.secret) })
    expect(added).toMatchObject({ status: 'signed_in', user: { username: 'owner.one' } })
    expect(added.recoveryCodes).toHaveLength(10)

    expect((await page.addPasskey('MacBook')).recoveryCodes).toBeNull()
    expect((await failure(page.addPasskey('again'))).kind).toBe('passkey_taken')
    const overview = await page.security()
    expect(overview).toMatchObject({
      required: true,
      confirmed: true,
      recoveryCodesLeft: 10,
      passkeys: [{ name: 'MacBook', lastUsedAt: null }],
    })
    expect(new Date(overview.totp!.createdAt).getTime()).toBeGreaterThan(0)
    await page.signOut()

    expect(await page.signIn(login)).toEqual({ status: 'second_factor_required', methods: ['totp', 'recovery_code', 'passkey'] })
    expect((await failure(page.secondStep({ code: '000000' }))).kind).toBe('second_factor_invalid')
    expect(await page.secondStep({ recoveryCode: added.recoveryCodes![0]! })).toMatchObject({ status: 'signed_in', recoveryCodesLeft: 9 })
    await page.signOut()
    expect((await failure(page.secondStep({ code: '000000' }))).kind).toBe('sign_in_expired')
    expect(await page.signInWithPasskey()).toMatchObject({ status: 'signed_in', user: { username: 'owner.one' } })

    clock.advance(11 * 60_000)
    expect((await page.security()).confirmed).toBe(false)
    expect((await failure(page.newRecoveryCodes())).kind).toBe('confirmation_required')
    await page.confirm({ password: PASSWORD, code: clock.next(app.secret) })
    expect(await page.newRecoveryCodes()).toHaveLength(10)
    clock.advance(11 * 60_000)
    await page.confirmWithPasskey()
    await page.removeTotp()
    expect((await failure(page.removePasskey(overview.passkeys[0]!.id))).kind).toBe('last_second_factor')
  })
})

describe('what a person is told', () => {
  const problem = (body: object) => JSON.stringify(body)

  it('how long to wait', async () => {
    const limited = problem({ code: 'rate_limited', reason: 'too_many_attempts' })
    for (const [seconds, minutes] of [
      ['1', '1분'],
      ['61', '2분'],
      ['900', '15분'],
    ] as const) {
      const e = await failure(answering(429, limited, { 'retry-after': seconds }).signIn({ login: 'a', password: 'b' }))
      expect(e).toMatchObject({ kind: 'too_many_attempts', message: `시도 횟수를 초과했습니다. ${minutes} 뒤에 다시 시도하세요.` })
    }
    // 프록시가 낸 429에는 머리말이나 본문이 없을 수 있다.
    for (const headers of [{}, { 'retry-after': 'Fri, 01 Jan 2027 00:00:00 GMT' }] as Record<string, string>[]) {
      expect((await failure(answering(429, '', headers).signIn({ password: 'b' }))).message).toContain('1분 뒤에')
    }
  })

  it('that the server is away, not that the password is wrong', async () => {
    const offline = createAuthClient({ fetch: () => Promise.reject(new TypeError('Failed to fetch')) })
    expect(await failure(offline.signIn({ password: 'b' }))).toMatchObject({ kind: 'offline', status: null })
    expect((await failure(answering(502, '<html>Bad Gateway</html>').signIn({ password: 'b' }))).kind).toBe('unavailable')
    expect((await failure(answering(503, problem({ code: 'unavailable' })).session())).kind).toBe('unavailable')
    expect(await failure(answering(500, problem({ code: 'internal_error', requestId: 'r-1' })).signOut())).toMatchObject({
      kind: 'unexpected',
      requestId: 'r-1',
    })
  })

  it('nothing is taken for a sign-in unless the server says so', async () => {
    for (const body of [
      '{}',
      '<html></html>',
      problem({ status: 'signed_in' }),
      problem({ status: 'something_new', user: { id: 'u1' } }),
    ]) {
      expect((await failure(answering(200, body).signIn({ login: 'a', password: 'b' }))).kind, body).toBe('unexpected')
    }
    // 둘째 단계가 끝났는데 또 둘째 단계라고 하면 로그인이 아니다.
    const again = problem({ status: 'second_factor_required', methods: ['totp'] })
    expect((await failure(answering(200, again).secondStep({ code: '123456' }))).kind).toBe('unexpected')
    expect((await failure(answering(200, '{}').config())).kind).toBe('unexpected')
  })

  it('in the words of the app when it gives its own', async () => {
    const english = createAuthClient({
      fetch: async () => new Response(problem({ reason: 'invalid_credentials' }), { status: 401 }),
      messages: { invalid_credentials: 'Wrong username or password.' },
    })
    expect((await failure(english.signIn({ login: 'a', password: 'b' }))).message).toBe('Wrong username or password.')
  })

  it('in the words of the server when it gives a reason the page does not know', async () => {
    const blocked = { code: 'permission_denied', reason: 'account_blocked', userMessage: '비활성화된 계정입니다.' }
    const e = await failure(answering(403, problem(blocked)).signIn({ login: 'a', password: 'b' }))
    expect(e).toMatchObject({ kind: 'unexpected', reason: 'account_blocked', message: '비활성화된 계정입니다.' })
    // 까닭이 없거나 아는 것이면 지금까지처럼 화면의 글이다.
    const { reason: _, ...plain } = blocked
    for (const body of [plain, { ...blocked, reason: 'cross_origin' }, { ...blocked, userMessage: 3 }]) {
      expect((await failure(answering(403, problem(body)).signIn({ login: 'a', password: 'b' }))).message).not.toBe(blocked.userMessage)
    }
  })

  it('never the password', async () => {
    const e = await failure(answering(500, 'secret echo: hunter2').signIn({ login: 'a', password: 'hunter2' }))
    expect(`${e.message} ${JSON.stringify(e)} ${String(e.cause)}`).not.toContain('hunter2')
  })
})

describe('a passkey in the browser', () => {
  const state = 'state'
  const signInOptions = { challenge: 'AAAA', rpId: 'stamp.example.com', userVerification: 'required' }
  const creation = { challenge: 'AAAA', rp: { name: 'x' }, user: { id: 'dTE', name: 'mina', displayName: 'mina' }, pubKeyCredParams: [] }
  const refusing = (e: unknown, options: object = signInOptions) =>
    createAuthClient({
      fetch: async () => new Response(JSON.stringify({ options, state })),
      credentials: { create: () => Promise.reject(e), get: () => Promise.reject(e) },
    })

  it('tells a cancelled prompt from a browser that cannot do it', async () => {
    const error = (name: string) => new DOMException('The operation failed.', name)
    for (const name of ['NotAllowedError', 'AbortError']) {
      expect((await failure(refusing(error(name)).signInWithPasskey())).kind, name).toBe('passkey_cancelled')
    }
    // 다른 주소로 연 화면이거나 지원하지 않는 기기다.
    for (const name of ['SecurityError', 'NotSupportedError']) {
      expect((await failure(refusing(error(name)).signInWithPasskey())).kind, name).toBe('passkey_unavailable')
    }
    expect((await failure(refusing(error('InvalidStateError'), creation).addPasskey('x'))).kind).toBe('passkey_taken')
    await expect(refusing(new TypeError('bug')).signInWithPasskey()).rejects.toThrow('bug')
  })

  it('says so before it asks the server when the browser has none, as on an http page', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
    const e = await failure(createAuthClient({ fetch }).signInWithPasskey())
    expect(e).toMatchObject({ kind: 'passkey_unavailable', status: null })
    expect(fetch).not.toHaveBeenCalled()
  })
})

it('deviceName names the place where the passkey was made', () => {
  const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15'
  for (const [userAgent, touch, name] of [
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)', 5, 'iPhone'],
    [mac, 0, 'Mac'],
    [mac, 5, 'iPad'], // iPadOS는 Mac이라고 답한다.
    ['Mozilla/5.0 (Linux; Android 16; Pixel 9)', 5, 'Android'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 10, 'Windows'],
    ['Mozilla/5.0 (X11; Linux x86_64)', 0, 'Linux'],
    ['something', 0, '패스키'],
  ] as const) {
    expect(deviceName({ userAgent, maxTouchPoints: touch }), userAgent).toBe(name)
  }
})

describe('httpsAddress', () => {
  const page = { protocol: 'http:', pathname: '/setup', search: '?a=1', hash: '#7KQ2M-9TX4C-HB6RN-3WYPD' }

  it('keeps the page and the key', () => {
    expect(httpsAddress(PUBLIC_URL, page)).toBe('https://stamp.example.com/setup?a=1#7KQ2M-9TX4C-HB6RN-3WYPD')
  })

  it('stays when the page is already safe or the server has no https address', () => {
    expect(httpsAddress(PUBLIC_URL, { ...page, protocol: 'https:' })).toBeNull()
    expect(httpsAddress('http://localhost:3000', page)).toBeNull()
    expect(httpsAddress(null, page)).toBeNull()
  })

  it('never leaves for another site, whatever the path looks like', () => {
    for (const pathname of ['//evil.example/setup', '/\\evil.example/setup', '///evil.example', '/https://evil.example']) {
      expect(new URL(httpsAddress(PUBLIC_URL, { ...page, pathname })!).host, pathname).toBe('stamp.example.com')
    }
  })
})

it('looksLikeKey tells a key from an old token', () => {
  for (const key of ['7KQ2M-9TX4C-HB6RN-3WYPD', ' 7kq2m9tx4chb6rn3wypd ', 'oIabc defgh jkmnp qrstv'])
    expect(looksLikeKey(key), key).toBe(true)
  for (const token of ['', 'short', 'a'.repeat(32), 'kzJ+0/abcdefghijklmn', '7KQ2M-9TX4C-HB6RN-3WYP']) {
    expect(looksLikeKey(token), token).toBe(false)
  }
})
