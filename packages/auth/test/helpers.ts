import { createHash, randomBytes } from 'node:crypto'
import { coreDbSource, createDb, grantAppLogin, runMigrations } from '@sillplate/db'
import type { DbHandle } from '@sillplate/db'
import { createTestAppLogin, createTestDatabase } from '@sillplate/testing'
import { HttpProblem, toProblemBody } from '@sillplate/http'
import pg from 'pg'
import { onTestFinished, vi } from 'vitest'
import { createAuth } from '../src/auth.ts'
import { totpCode } from '../src/totp.ts'
import type { Auth, AuthEvent, AuthOptions } from '../src/auth.ts'
import type { PasswordFormat } from '../src/types.ts'
import type { AuthRequest } from '../src/request.ts'
import { authGrants, authSource } from '../src/source.ts'

export const SOURCES = [coreDbSource, authSource]
export const SECRET = 'test-secret-test-secret-test-secret'

export type TestDb = DbHandle & {
  url: string
  /** 마이그레이션을 실행한 로그인의 풀. 앱 로그인이 볼 수 없는 것을 확인할 때 쓴다. */
  owner: DbHandle
}

// 컨테이너 여럿과 비밀번호 해시가 함께 도는 CI에서 기본 5초는 짧다.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 180_000 })

const quiet = { onError: () => undefined }

const templates = new Map<string, Promise<string>>()
/** 마이그레이션까지 마친 DB를 서버마다 하나 만들어 본으로 쓴다. 시험마다 마이그레이션을 돌리지 않는다. */
function template(serverUrl: string): Promise<string> {
  const make = async () => {
    const url = await createTestDatabase(serverUrl)
    const db = createDb({ DATABASE_URL: url, DATABASE_POOL_MAX: 1 }, quiet)
    await runMigrations({ pool: db.pool, sources: SOURCES })
    await db.close()
    return new URL(url).pathname.slice(1)
  }
  const found = templates.get(serverUrl) ?? make()
  templates.set(serverUrl, found)
  return found
}

/** `roles` 모드. 앱은 실제 배포처럼 슈퍼유저가 아닌 로그인으로 접속한다. */
export async function rolesDatabase(serverUrl: string): Promise<TestDb> {
  const url = await createTestDatabase(serverUrl, { template: await template(serverUrl) })
  const owner = createDb({ DATABASE_URL: url, DATABASE_POOL_MAX: 3 }, quiet)
  const login = await createTestAppLogin(url)
  await grantAppLogin({ pool: owner.pool, login: login.role, grants: authGrants })
  const app = createDb({ DATABASE_URL: login.url, DATABASE_POOL_MAX: 5 }, quiet)
  return { ...app, url: login.url, owner, close: () => Promise.all([app.close(), owner.close()]).then(() => undefined) }
}

/** `single` 모드. 역할을 만들 수 없는 로그인 하나가 주인이자 앱이다. */
export async function singleDatabase(serverUrl: string): Promise<TestDb> {
  const url = new URL(await createTestDatabase(serverUrl))
  const role = `single_${randomBytes(6).toString('hex')}`
  const admin = new pg.Client({ connectionString: serverUrl })
  await admin.connect()
  // 이름과 비밀번호는 위에서 만든 [a-z0-9_]뿐이다.
  await admin.query(`CREATE ROLE ${role} LOGIN NOSUPERUSER PASSWORD '${role}'`)
  await admin.query(`ALTER DATABASE ${url.pathname.slice(1)} OWNER TO ${role}`)
  await admin.end()
  url.username = role
  url.password = role
  const app = createDb({ DATABASE_URL: url.toString(), DATABASE_POOL_MAX: 5 }, quiet)
  await runMigrations({ pool: app.pool, sources: SOURCES })
  return { ...app, url: url.toString(), owner: app }
}

export const PASSWORD = 'correct horse battery staple'
export const PUBLIC_URL = 'https://stamp.example.com'

export type Reply = { status: number; headers: Record<string, string>; cookies: string[]; body: any }
export type CallOptions = { headers?: Record<string, string>; cookie?: string; remoteAddress?: string; encrypted?: boolean }

/** 어댑터가 하는 일을 흉내 낸다. 브라우저가 같은 화면에서 보낸 요청이 기본이다. */
export function client(auth: Auth) {
  const send = async (method: string, path: string, body: unknown, opts: CallOptions = {}): Promise<Reply> => {
    const headers: Record<string, string> = { host: 'stamp.example.com', origin: PUBLIC_URL, ...opts.headers }
    if (opts.cookie) headers.cookie = opts.cookie
    for (const [name, value] of Object.entries(headers)) if (value === '') delete headers[name]
    const request: AuthRequest = {
      method,
      path,
      headers,
      body,
      remoteAddress: opts.remoteAddress ?? '203.0.113.9',
      encrypted: opts.encrypted,
    }
    try {
      await auth.gate(request)
      const route = auth.routes.find((r) => r.method === method && r.path === path)
      if (!route) return { status: 404, headers: {}, cookies: [], body: undefined }
      return { body: undefined, ...(await route.handle(request)) }
    } catch (e) {
      if (!(e instanceof HttpProblem)) throw e
      return { status: e.status, headers: e.headers ?? {}, cookies: [], body: toProblemBody(e, { requestId: 'test' }).body }
    }
  }
  return {
    post: (path: string, body?: unknown, opts?: CallOptions) => send('POST', path, body, opts),
    get: (path: string, opts?: CallOptions) => send('GET', path, undefined, opts),
  }
}

/** `Set-Cookie` 값들을 다음 요청의 `Cookie`로. 비운 쿠키는 뺀다. */
export function jar(...sets: string[][]): string {
  const cookies = new Map<string, string>()
  for (const line of sets.flat()) {
    const [pair = '', ...attributes] = line.split(';')
    const name = pair.slice(0, pair.indexOf('='))
    if (attributes.some((a) => /^\s*max-age=0$/i.test(a))) cookies.delete(name)
    else cookies.set(name, pair.slice(name.length + 1))
  }
  return [...cookies].map(([name, value]) => `${name}=${value}`).join('; ')
}

/** 해시의 꼴이 상관없는 시험에서 쓴다. 진짜 해시는 하나에 수십 ms가 걸린다. 진짜를 쓰려면 `previous: undefined`를 준다. */
const FAST: PasswordFormat = {
  hash: async (password) => `fast:${createHash('sha256').update(password).digest('hex')}`,
  verify: async (hash, password) => hash === (await FAST.hash(password)),
}

export type TestAuth = {
  auth: Auth
  log: string[]
  warnings: string[]
  events: AuthEvent[]
  call: ReturnType<typeof client>
  key(): string
}

/** 포트를 잡았지만 `announceSetup`을 아직 부르지 않은 서버. */
export const silentAuth = (db: TestDb, extra: Partial<AuthOptions> = {}, config: Partial<AuthOptions['config']> = {}): Auth =>
  createAuth({
    pool: db.pool,
    config: { PUBLIC_URL, DEPLOYMENT_MODE: 'selfhost', AUTH_SECRET: SECRET, ...config },
    service: { name: 'mintage-stamp', command: 'mintage-server' },
    previous: { password: FAST },
    ...extra,
  })

/** 서버 하나를 띄운 것과 같다. 로그에 나온 마지막 키를 `key()`로 읽는다. */
export async function startAuth(
  db: TestDb,
  extra: Partial<AuthOptions> = {},
  config: Partial<AuthOptions['config']> = {},
): Promise<TestAuth> {
  const log: string[] = []
  const warnings: string[] = []
  const events: AuthEvent[] = []
  const auth = silentAuth(
    db,
    { onWarning: (message) => warnings.push(message), onEvent: (event) => void events.push(event), ...extra },
    config,
  )
  await auth.announceSetup((line) => log.push(line))
  const key = () => [...log.join('\n').matchAll(/\/setup#([0-9A-Z-]{23})$/gm)].at(-1)?.[1] ?? 'no-key-in-log'
  return { auth, log, warnings, events, call: client(auth), key }
}

export const SETUP = { organizationName: '우리 팀', signInPolicy: 'password', username: 'Owner.One', password: PASSWORD }

/** 첫 설정까지 마친 서버. */
export async function completedAuth(db: TestDb, extra: Partial<AuthOptions> = {}, config: Partial<AuthOptions['config']> = {}) {
  const started = await startAuth(db, extra, config)
  const done = await started.call.post('/api/auth/setup', { key: started.key(), ...SETUP })
  if (done.status !== 200) throw new Error(`setup failed: ${JSON.stringify(done.body)}`)
  return { ...started, done, cookie: jar(done.cookies) }
}

/** 이 시험이 끝날 때까지 DB로 가는 모든 질의(트랜잭션 안의 것까지)를 글로 모은다. */
export function recordQueries(): () => string[] {
  const spy = vi.spyOn(pg.Client.prototype, 'query')
  onTestFinished(() => spy.mockRestore())
  return () =>
    spy.mock.calls.map(([query, values]) =>
      JSON.stringify([(query as { text?: string }).text ?? query, (query as { values?: unknown }).values ?? values]),
    )
}

export const SECOND_FACTOR = { encryptionKeys: `k1:${Buffer.alloc(32, 7).toString('base64')}` }

/** 시계를 30초씩 밀며 인증 앱의 다음 코드를 낸다. 쓴 코드는 다시 받지 않으므로 시험마다 새 코드가 필요하다. */
export function authenticatorClock() {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
  onTestFinished(() => void vi.useRealTimers())
  const advance = (ms: number) => void vi.setSystemTime(Date.now() + ms)
  return {
    advance,
    /** `secret`은 `totp/setup`이 준 base32 글자다. */
    next(secret: string): string {
      advance(30_000)
      return totpCode(fromBase32(secret), Math.floor(Date.now() / 30_000))
    },
  }
}

function fromBase32(text: string): Buffer {
  const bits = Array.from(text, (c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('')
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)))
}

/** 첫 설정을 마치고 인증 앱까지 켠 서버. */
export async function secondFactorAuth(db: TestDb, extra: Partial<AuthOptions> = {}) {
  const clock = authenticatorClock()
  const started = await completedAuth(db, { secondFactor: SECOND_FACTOR, ...extra })
  const { body } = await started.call.post('/api/auth/totp/setup', {}, { cookie: started.cookie })
  const turnedOn = await started.call.post(
    '/api/auth/totp',
    { state: body.state, code: clock.next(body.secret) },
    { cookie: started.cookie },
  )
  if (turnedOn.status !== 200) throw new Error(`totp failed: ${JSON.stringify(turnedOn.body)}`)
  const secret: string = body.secret
  return { ...started, clock, secret, recoveryCodes: turnedOn.body.recoveryCodes as string[], code: () => clock.next(secret) }
}
