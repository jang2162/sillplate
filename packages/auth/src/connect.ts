import { createHash, randomInt } from 'node:crypto'
import { problems } from '@sillplate/http'
import type pg from 'pg'
import { z } from 'zod'
import type { AuthEvent, AuthResponse, AuthRoute } from './auth.ts'
import type { ConnectApproval, ConnectReview, SessionUser } from './contract.ts'
import type { StoredSession } from './engine.ts'
import { sameHash, shortCode } from './key.ts'
import { assertValid, NO_STORE, parse, text, unauthenticated, zodErrors } from './problem.ts'
import type { AuthRequest } from './request.ts'
import * as store from './store.ts'
import { tickets } from './ticket.ts'
import type { ConnectAsk, ConnectOptions, WithCookies } from './types.ts'

/**
 * CLI와 앱을 로그인한 브라우저에서 승인해 연결하는 길(ADR-0015). 프로그램이 요청을 만들고, 브라우저가 승인하며 숫자를 받고,
 * 프로그램이 그 숫자와 자기만 가진 비밀값을 함께 내 서비스가 만든 토큰을 받는다. 프로그램에는 세션도 쿠키도 주지 않는다.
 */

/** 프로그램이 시작한 때부터 승인할 때까지. 새 기기에서는 로그인부터 해야 해 앱 로그인보다 길다. */
const REQUEST_MS = 10 * 60_000
/** 승인한 때부터 숫자를 낼 때까지. */
const CODE_MS = 5 * 60_000
/** 한 요청에 틀릴 수 있는 횟수. 다시 승인해도 이어서 센다. */
const TRIES = 5
const MAX_NAME = 40
const MAX_DATA = 1024
/** 서명과 DB의 줄에 적는 쓰임. 앱 로그인(`app-sign-in`)의 것과 서로 통하지 않는다. */
const PURPOSE = 'connect'

type Deps = {
  pool: pg.Pool
  publicUrl: string
  authSecret: string
  options: ConnectOptions
  authenticate(request: AuthRequest): Promise<WithCookies<StoredSession | null>>
  assertSafeTransport(request: AuthRequest): void
  assertNotPlain(request: AuthRequest): void
  /** 서비스가 막은 계정이면 던진다. */
  assertNotBlocked(account: { id: string; username: string }): Promise<void>
  isBlocked(e: unknown): boolean
  assertConfirmed(session: StoredSession): void
  /** 비밀번호를 바꾸면 달라지는 이름. */
  epoch(account: store.AccountRow): string
  userOf(account: store.AccountRow): SessionUser
  emit(action: AuthEvent['action'], user: AuthEvent['user'], request?: AuthRequest, more?: Partial<AuthEvent>): Promise<void>
}

const expired = () => unauthenticated('connect_expired', 'The request ran out of time, was denied or was already used. Start again.')
const invalid = () => unauthenticated('connect_code_invalid', 'The number is wrong.')
const exhausted = () => unauthenticated('connect_code_exhausted', 'The number was wrong five times. Start again.')

const sha256 = (value: string | Uint8Array) => createHash('sha256').update(value).digest()
/** 32바이트의 base64url. */
const secret = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
const requestBody = z.object({ request: text })

/** 승인한 사람. `code`는 숫자의 해시다. */
type Approval = { userId: string; sessionId: string; epoch: string; until: number; code: string }

/**
 * 프로그램이 적은 글이다. 보이지 않는 글자와 글의 방향을 바꾸는 글자를 걷고 자른다. 남겨 두면 다른 이름처럼 보이게 하거나 옆의 글을 뒤집는다.
 */
function shownName(raw: string): string {
  const visible = raw
    .normalize('NFC')
    .replace(/[\p{Z}\t\n\r]+/gu, ' ')
    .replace(/[\p{C}\p{Default_Ignorable_Code_Point}\u2800]/gu, '')
  return Array.from(visible.trim()).slice(0, MAX_NAME).join('').trim()
}

/** `127.0.0.1`과 `[::1]`의 포트만. `localhost`는 이름이라 다른 곳으로 풀릴 수 있다. */
const LOOPBACK = /^http:\/\/(127\.0\.0\.1|\[::1\]):([1-9][0-9]{0,4})\/?$/
type WayBack = { v6: boolean; port: number }
function wayBack(written: string): WayBack | null {
  const [, host, port] = LOOPBACK.exec(written) ?? []
  return host && Number(port) <= 65_535 ? { v6: host !== '127.0.0.1', port: Number(port) } : null
}
const writeWayBack = ({ v6, port }: WayBack) => `http://${v6 ? '[::1]' : '127.0.0.1'}:${port}`

// 주소에 싣는 꼴. 사람이 터미널에서 복사하는 글이라 JSON 대신 바이트로 줄인다.
// 표시(1) 기한(4, 초) 포트(2, 돌아갈 곳이 있을 때만) 비밀값의 해시(32) 이름의 길이(1) 이름 data의 JSON
const HAS_WAY_BACK = 1
const IS_V6 = 2
const UUIDS = /"([0-9a-f]{8})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{12})"/g
/** JSON의 글에는 제어 문자가 그대로 나오지 않으므로 UUID를 줄인 자리의 표시로 쓴다. */
const UUID_MARK = 1

function packJson(json: string): Buffer {
  const parts: Buffer[] = []
  let at = 0
  for (const found of json.matchAll(UUIDS)) {
    parts.push(Buffer.from(json.slice(at, found.index)), Buffer.from([UUID_MARK]), Buffer.from(found.slice(1).join(''), 'hex'))
    at = found.index + found[0].length
  }
  return Buffer.concat([...parts, Buffer.from(json.slice(at))])
}

function unpackJson(packed: Buffer): string {
  let json = ''
  for (let at = 0; at < packed.length;) {
    const mark = packed.indexOf(UUID_MARK, at)
    if (mark < 0) return json + packed.subarray(at).toString()
    const uuid = packed
      .subarray(mark + 1, mark + 17)
      .toString('hex')
      .replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-')
    json += `${packed.subarray(at, mark).toString()}"${uuid}"`
    at = mark + 17
  }
  return json
}

type Asked = {
  /** 저장할 줄의 번호. */
  id: string
  /** 브라우저가 숫자를 나를 때 함께 내는 표시. 프로그램이 자기 요청인지 견준다. 이것으로 저장한 줄을 찾을 수는 없다. */
  tag: string
  expires: number
  returnTo: string | null
  verifierHash: Buffer
  name: string
  /** 프로그램이 보낸 그대로. */
  data: unknown
}

export function createConnect(deps: Deps): AuthRoute[] {
  const { pool, options } = deps
  const signed = tickets(deps.authSecret)
  const dataSchema = options.data ?? z.undefined()

  function write(asked: { wayBack: WayBack | null; verifierHash: string; name: string; json: string }): string {
    const head = Buffer.alloc(asked.wayBack ? 7 : 5)
    head[0] = asked.wayBack ? HAS_WAY_BACK | (asked.wayBack.v6 ? IS_V6 : 0) : 0
    head.writeUInt32BE(Math.floor((Date.now() + REQUEST_MS) / 1000), 1)
    if (asked.wayBack) head.writeUInt16BE(asked.wayBack.port, 5)
    const name = Buffer.from(asked.name)
    return signed.pack(
      PURPOSE,
      Buffer.concat([head, Buffer.from(asked.verifierHash, 'base64url'), Buffer.from([name.length]), name, packJson(asked.json)]),
    )
  }

  /** 서명만 본다. 기한은 자리마다 다르다. */
  function read(request: string): Asked {
    const bytes = signed.unpack(PURPOSE, request)
    if (!bytes) throw expired()
    const flags = bytes[0]!
    const hashAt = flags & HAS_WAY_BACK ? 7 : 5
    const nameAt = hashAt + 33
    const dataAt = nameAt + bytes[hashAt + 32]!
    const json = unpackJson(bytes.subarray(dataAt))
    const hash = sha256(request)
    return {
      id: hash
        .subarray(16)
        .toString('hex')
        .replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-'),
      tag: hash.subarray(0, 16).toString('base64url'),
      expires: bytes.readUInt32BE(1) * 1000,
      returnTo: flags & HAS_WAY_BACK ? writeWayBack({ v6: (flags & IS_V6) !== 0, port: bytes.readUInt16BE(5) }) : null,
      verifierHash: bytes.subarray(hashAt, hashAt + 32),
      name: bytes.subarray(nameAt, dataAt).toString(),
      data: json === '' ? undefined : JSON.parse(json),
    }
  }

  /** 승인하거나 거부할 수 있는 요청. */
  function readOpen(body: unknown): Asked {
    const asked = read(parse(requestBody, body).request)
    if (asked.expires <= Date.now()) throw expired()
    return asked
  }

  const askOf = (asked: Asked, user: SessionUser): ConnectAsk => {
    const data = dataSchema.safeParse(asked.data)
    if (!data.success) throw expired() // 시작한 뒤에 서비스가 받는 것이 바뀌었다.
    return { user, name: asked.name, data: data.data }
  }

  const seconds = (ms: number) => Math.ceil(ms / 1000)
  const answer = (body: unknown, cookies: string[] = []): AuthResponse => ({ status: 200, headers: NO_STORE, cookies, body })
  const codeHash = ({ id }: Asked, code: string) => signed.mac(`${PURPOSE} code`, `${id}\n${code}`)
  /** 터미널과 승인 화면에 함께 보이는 값. 숫자를 저절로 나르는 길에만 있다. 손으로 옮기는 길에는 옮길 숫자가 이미 하나 있다. */
  const compareCode = (request: string) => shortCode(sha256(`${PURPOSE} compare\n${request}`))
  const who = ({ id, username }: { id: string; username: string }) => ({ id, username })

  const assertOpen = (held: store.PendingRequest<Approval>) => {
    if (held.closed) throw expired()
    if (held.wrong >= TRIES) throw exhausted()
  }
  /** 쓴 요청을 기한이 지난 뒤 다시 승인받지 못하게, 줄은 요청보다 오래 남긴다. */
  const openRow = (client: pg.ClientBase, asked: Asked) =>
    store.openRequest<Approval>(client, PURPOSE, asked.id, asked.expires + CODE_MS - Date.now())

  /** DB에 쓰지 않는다. 로그인하지 않은 사람이 쏟아부어도 쌓이는 것이 없다. */
  async function start(request: AuthRequest): Promise<AuthResponse> {
    deps.assertNotPlain(request)
    const body = parse(
      z.object({ verifierHash: secret, name: text, returnTo: text.optional(), data: z.unknown().optional() }),
      request.body,
    )
    const back = body.returnTo === undefined ? null : wayBack(body.returnTo)
    const data = dataSchema.safeParse(body.data)
    const json = body.data === undefined ? '' : JSON.stringify(body.data)
    assertValid([
      body.returnTo !== undefined && !back
        ? { path: 'returnTo', code: 'invalid_format', message: 'Must be http://127.0.0.1:<port> or http://[::1]:<port>.' }
        : null,
      ...(data.success ? [] : zodErrors(data.error.issues, ['data'])),
      json.length > MAX_DATA ? { path: 'data', code: 'too_long', message: `Must be at most ${MAX_DATA} characters as JSON.` } : null,
    ])
    const written = write({ wayBack: back, verifierHash: body.verifierHash, name: shownName(body.name), json })
    return answer({
      request: written,
      url: `${deps.publicUrl}/connect#${written}`,
      tag: read(written).tag,
      ...(back ? { code: compareCode(written) } : {}),
      expiresIn: seconds(REQUEST_MS),
    })
  }

  /** 승인 화면을 여는 사람. */
  async function person(request: AuthRequest) {
    const { value: session, cookies } = await deps.authenticate(request)
    if (!session) throw problems.unauthenticated()
    deps.assertSafeTransport(request)
    return { session, cookies }
  }

  async function review(request: AuthRequest): Promise<AuthResponse> {
    const { session, cookies } = await person(request)
    const written = parse(requestBody, request.body).request
    const asked = read(written)
    const held = await store.findRequest<Approval>(pool, PURPOSE, asked.id)
    // 승인은 그 세션에 묶인다. 다시 로그인한 사람에게 낸 숫자가 있다고 하면, 통하지 않는 숫자를 믿고 기다린다.
    const mine = held?.approval?.sessionId === session.id ? held.approval.until : 0
    const status = held?.closed ? (held.closed === 'denied' ? 'denied' : 'connected') : mine > Date.now() ? 'approved' : 'waiting'
    if (status === 'waiting' && asked.expires <= Date.now()) throw expired()
    const details = (await options.review?.(askOf(asked, session.user))) ?? null
    const body: ConnectReview = {
      status,
      name: asked.name,
      code: asked.returnTo === null ? null : compareCode(written),
      user: session.user,
      details,
      expiresIn: Math.max(0, seconds((status === 'approved' ? mine : asked.expires) - Date.now())),
    }
    return answer(body, cookies)
  }

  async function approve(request: AuthRequest): Promise<AuthResponse> {
    const { session, cookies } = await person(request)
    const asked = readOpen(request.body)
    const { userId } = parse(z.object({ userId: z.uuid() }), request.body)
    // 화면을 연 뒤 다른 탭에서 다른 사람으로 로그인했다. 화면에 보인 사람이 아닌 계정을 내주지 않는다.
    if (userId !== session.user.id) {
      throw problems.conflict({ reason: 'account_changed', detail: 'The browser is now signed in as another account.' })
    }
    await deps.assertNotBlocked(session.user)
    if (options.confirm) deps.assertConfirmed(session)
    await options.review?.(askOf(asked, session.user))
    const account = await store.findById(pool, userId)
    if (!account) throw problems.unauthenticated()
    const code = String(randomInt(1_000_000)).padStart(6, '0')
    await store.inTransaction(pool, async (client) => {
      const held = await openRow(client, asked)
      if (!held) throw expired()
      assertOpen(held)
      const until = Date.now() + CODE_MS
      const approval = { userId, sessionId: session.id, epoch: deps.epoch(account), until, code: codeHash(asked, code) }
      await store.saveRequest(client, asked.id, { ...held, approval })
    })
    await deps.emit('auth.connect_approved', who(account), request, { connection: asked.name })
    const body: ConnectApproval = { code, tag: asked.tag, returnTo: asked.returnTo, user: session.user, expiresIn: seconds(CODE_MS) }
    return answer(body, cookies)
  }

  async function deny(request: AuthRequest): Promise<AuthResponse> {
    const { session, cookies } = await person(request)
    const asked = readOpen(request.body)
    await store.inTransaction(pool, async (client) => {
      const held = await openRow(client, asked)
      if (!held || held.closed === true) throw expired()
      await store.saveRequest(client, asked.id, { ...held, approval: null, closed: 'denied' })
    })
    await deps.emit('auth.connect_denied', who(session.user), request, { connection: asked.name })
    return answer({ tag: asked.tag, returnTo: asked.returnTo }, cookies)
  }

  /** 숫자를 견주고, 틀리면 센다. 맞아도 아직 쓴 것으로 적지 않는다. */
  async function check(request: AuthRequest, asked: Asked, code: string): Promise<Approval> {
    const found = await store.inTransaction(pool, async (client) => {
      const held = await store.lockRequest<Approval>(client, PURPOSE, asked.id)
      if (held) assertOpen(held)
      const approval = held?.approval
      if (!held || !approval) {
        if (asked.expires <= Date.now()) throw expired()
        return null // 아직 아무도 승인하지 않았다. 맞힐 숫자가 없어 세지 않는다.
      }
      if (approval.until <= Date.now()) throw expired()
      if (sameHash(Buffer.from(approval.code), Buffer.from(code))) return { approval, wrong: 0 }
      await store.saveRequest(client, asked.id, { ...held, wrong: held.wrong + 1 })
      return { approval, wrong: held.wrong + 1 }
    })
    if (!found) throw invalid()
    if (found.wrong === 0) return found.approval
    const account = await store.findById(pool, found.approval.userId)
    await deps.emit('auth.connect_failed', account && who(account), request, { outcome: 'failure', connection: asked.name })
    throw found.wrong >= TRIES ? exhausted() : invalid()
  }

  async function finish(request: AuthRequest): Promise<AuthResponse> {
    deps.assertNotPlain(request)
    const body = parse(z.object({ request: text, verifier: text, code: text }), request.body)
    const asked = read(body.request)
    // 비밀값을 먼저 본다. 주소나 숫자만 주운 사람은 횟수도 줄이지 못한다.
    if (!sameHash(sha256(body.verifier), asked.verifierHash)) throw expired()
    const code = body.code.replace(/[\s-]/g, '')
    if (!/^[0-9]{6}$/.test(code)) throw invalid()
    const hash = codeHash(asked, code)
    const { userId } = await check(request, asked, hash)

    // 서비스의 함수라 자기 연결을 더 빌릴 수 있다. 트랜잭션을 쥔 채 부르지 않는다.
    const seen = await store.findById(pool, userId)
    if (!seen) throw expired()
    await deps.assertNotBlocked(seen).catch(async (e: unknown) => {
      if (deps.isBlocked(e)) await deps.emit('auth.connect_failed', who(seen), request, { outcome: 'denied', connection: asked.name })
      throw e
    })
    const { account, result } = await store.inTransaction(pool, async (client) => {
      const held = await store.lockRequest<Approval>(client, PURPOSE, asked.id)
      const approval = held?.approval
      if (!held || held.closed || !approval || approval.code !== hash) throw expired()
      // 승인한 세션이 끝났거나, 비밀번호가 바뀌었다. 들킨 것을 막는 중일 수 있다. 둘 다 커밋할 때까지 붙든다.
      if (!(await store.holdSession(client, approval.sessionId))) throw expired()
      await store.holdPassword(client, userId)
      const account = await store.findById(client, userId)
      if (!account || deps.epoch(account) !== approval.epoch) throw expired()
      await store.saveRequest(client, asked.id, { ...held, approval: null, closed: true })
      return { account, result: (await options.issue(client, askOf(asked, deps.userOf(account)))) ?? null }
    })
    await deps.emit('auth.connected', who(account), request, { connection: asked.name })
    return answer({ user: deps.userOf(account), result })
  }

  return [
    { method: 'POST', path: '/api/auth/connect/start', handle: start },
    { method: 'POST', path: '/api/auth/connect/review', handle: review },
    { method: 'POST', path: '/api/auth/connect/approve', handle: approve },
    { method: 'POST', path: '/api/auth/connect/deny', handle: deny },
    { method: 'POST', path: '/api/auth/connect/finish', handle: finish },
  ]
}
