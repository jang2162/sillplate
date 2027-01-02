import { createHash, randomInt } from 'node:crypto'
import type pg from 'pg'
import { z } from 'zod'
import type { AuthEvent, AuthResponse, AuthRoute, Completion } from './auth.ts'
import type { SessionUser } from './contract.ts'
import { sameHash } from './key.ts'
import { NO_STORE, parse, text, unauthenticated } from './problem.ts'
import type { AuthRequest } from './request.ts'
import type { createSecondFactor } from './second-factor.ts'
import * as store from './store.ts'
import { tickets } from './ticket.ts'

/**
 * 패스키를 쓸 수 없는 앱을 브라우저에서 로그인시키는 길(ADR-0014). 앱이 요청을 만들고, 브라우저가 패스키로 승인하며 숫자를 받고,
 * 앱이 그 숫자와 자기만 가진 비밀값을 함께 내 세션을 받는다. 승인한 브라우저에는 세션도 쿠키도 만들지 않는다.
 */

/** 앱이 요청한 때부터 로그인할 때까지. */
const REQUEST_MS = 5 * 60_000
/** 한 요청에 틀릴 수 있는 횟수. 숫자를 새로 받아도 다시 세지 않는다. */
const TRIES = 5
const PURPOSE = 'app-sign-in'

type Deps = {
  pool: pg.Pool
  authSecret: string
  second: Pick<ReturnType<typeof createSecondFactor>, 'askPasskey' | 'provePasskey' | 'epoch' | 'hasPasskey'>
  assertSafeTransport(request: AuthRequest): void
  emit(action: AuthEvent['action'], user: AuthEvent['user'], request?: AuthRequest, more?: Partial<AuthEvent>): Promise<void>
  admit(request: AuthRequest, account: { id: string; username: string }, more?: Partial<AuthEvent>): Promise<void>
  complete(request: AuthRequest, account: store.AccountRow, proof: 'passkey', more?: Completion): Promise<AuthResponse>
  userOf(account: store.AccountRow): SessionUser
}

const expired = () =>
  unauthenticated('app_sign_in_expired', 'The request is older than five minutes or was already used. Start again in the app.')
const invalid = () => unauthenticated('app_code_invalid', 'The number is wrong.')
const exhausted = () => unauthenticated('app_code_exhausted', 'The number was wrong five times. Start again in the app.')

const sha256 = (value: string) => createHash('sha256').update(value).digest()
/** 32바이트의 base64url. */
const secret = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
const how = { method: 'passkey', throughBrowser: true } as const

type Asked = {
  /** 저장할 줄의 번호. */
  id: string
  /** 앱으로 돌아가는 링크에 싣는 표시. 앱이 자기 요청인지 견준다. 이것으로 저장한 줄을 찾을 수는 없다. */
  tag: string
  verifierHash: Buffer
  msLeft: number
}

export function createAppSignIn(deps: Deps): AuthRoute[] {
  const { pool, second } = deps
  const signed = tickets(deps.authSecret)

  function read(request: string): Asked {
    const ticket = signed.open(PURPOSE, request)
    if (!ticket) throw expired()
    const hash = sha256(request)
    return {
      id: hash
        .subarray(16)
        .toString('hex')
        .replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-'),
      tag: hash.subarray(0, 16).toString('base64url'),
      verifierHash: Buffer.from(ticket.data.verifierHash!, 'base64url'),
      msLeft: ticket.expires - Date.now(),
    }
  }

  const seconds = (ms: number) => Math.ceil(ms / 1000)
  const answer = (body: unknown): AuthResponse => ({ status: 200, headers: NO_STORE, cookies: [], body })
  const codeHash = ({ id }: Asked, code: string) => signed.mac(`${PURPOSE} code`, `${id}\n${code}`)
  const assertOpen = (held: store.PendingRequest<store.AppApproval>) => {
    if (held.closed) throw expired()
    if (held.wrong >= TRIES) throw exhausted()
  }

  /** DB에 쓰지 않는다. 로그인하지 않은 사람이 쏟아부어도 쌓이는 것이 없다. */
  async function start(request: AuthRequest): Promise<AuthResponse> {
    deps.assertSafeTransport(request)
    const { verifierHash } = parse(z.object({ verifierHash: secret }), request.body)
    const ticket = signed.sign(PURPOSE, { verifierHash }, REQUEST_MS)
    return answer({ request: ticket, tag: read(ticket).tag, expiresIn: seconds(REQUEST_MS) })
  }

  /** 패스키를 묻는다. 앞의 승인이 있으면 여기서 끝난다. 다른 계정으로 바꾸려는 사람의 앞 숫자가 그사이 쓰이지 않게 한다. */
  async function ask(request: AuthRequest): Promise<AuthResponse> {
    deps.assertSafeTransport(request)
    const asked = read(parse(z.object({ request: text }), request.body).request)
    await store.inTransaction(pool, async (client) => {
      const held = await store.lockRequest<store.AppApproval>(client, PURPOSE, asked.id)
      if (!held) return
      assertOpen(held)
      await store.saveRequest(client, asked.id, { ...held, approval: null })
    })
    return answer({ ...(await second.askPasskey(asked.id)), expiresIn: seconds(asked.msLeft) })
  }

  /** 이 요청을 위한 서명만 본다. 브라우저가 이미 로그인돼 있는지는 보지 않는다. */
  async function approve(request: AuthRequest): Promise<AuthResponse> {
    deps.assertSafeTransport(request)
    const { request: written, ...proof } = parse(z.looseObject({ request: text }), request.body)
    const asked = read(written)
    let key: store.PasskeyRow
    try {
      key = await second.provePasskey(proof, asked.id)
    } catch (e) {
      await deps.emit('auth.login_failed', null, request, { outcome: 'failure', ...how })
      throw e
    }
    const account = (await store.findById(pool, key.userId))!
    await deps.admit(request, account, how)
    const code = String(randomInt(1_000_000)).padStart(6, '0')
    await store.inTransaction(pool, async (client) => {
      const held = await store.openRequest<store.AppApproval>(client, PURPOSE, asked.id, asked.msLeft)
      if (!held) throw expired()
      assertOpen(held)
      const approval = {
        userId: account.id,
        passkeyId: key.id,
        epoch: second.epoch(account),
        signedAt: new Date().toISOString(),
        code: codeHash(asked, code),
      }
      await store.saveRequest(client, asked.id, { ...held, approval })
    })
    return answer({ code, tag: asked.tag, user: deps.userOf(account), expiresIn: seconds(asked.msLeft) })
  }

  /** 맞는 숫자면 요청을 닫고 승인을 돌려준다. 동시에 온 것 가운데 하나만 여기를 지난다. */
  async function redeem(request: AuthRequest, asked: Asked, code: string): Promise<store.AppApproval> {
    const given = codeHash(asked, code)
    const { approval, wrong } = await store.inTransaction(pool, async (client) => {
      const held = await store.lockRequest<store.AppApproval>(client, PURPOSE, asked.id)
      if (!held?.approval) {
        if (held) assertOpen(held)
        return { approval: null, wrong: null } // 아직 아무도 승인하지 않았다. 맞힐 숫자가 없어 세지 않는다.
      }
      assertOpen(held)
      if (sameHash(Buffer.from(held.approval.code), Buffer.from(given))) {
        await store.saveRequest(client, asked.id, { ...held, approval: null, closed: true })
        return { approval: held.approval, wrong: null }
      }
      const next = { ...held, wrong: held.wrong + 1 }
      await store.saveRequest(client, asked.id, next)
      return { approval: null, wrong: next }
    })
    if (approval) return approval
    if (!wrong) throw invalid()
    const account = await store.findById(pool, wrong.approval!.userId)
    await deps.emit('auth.login_failed', account && { id: account.id, username: account.username }, request, {
      outcome: 'failure',
      ...how,
    })
    throw wrong.wrong >= TRIES ? exhausted() : invalid()
  }

  async function finish(request: AuthRequest): Promise<AuthResponse> {
    deps.assertSafeTransport(request)
    const body = parse(z.object({ request: text, verifier: text, code: text }), request.body)
    const asked = read(body.request)
    // 비밀값을 먼저 본다. 요청이나 숫자만 주운 사람은 횟수도 줄이지 못한다.
    if (!sameHash(sha256(body.verifier), asked.verifierHash)) throw expired()
    const code = body.code.replace(/[\s-]/g, '')
    if (!/^[0-9]{6}$/.test(code)) throw invalid()
    const { userId, passkeyId, epoch, signedAt } = await redeem(request, asked, code)
    const account = await store.findById(pool, userId)
    // 승인한 뒤에 비밀번호를 바꾸거나 그 패스키를 지웠다. 들킨 것을 막는 중일 수 있다.
    if (!account || second.epoch(account) !== epoch || !(await second.hasPasskey(userId, passkeyId))) throw expired()
    await deps.admit(request, account, how)
    return deps.complete(request, account, 'passkey', {
      confirmedAt: new Date(signedAt),
      throughBrowser: true,
      passkeyId,
      outdated: expired,
    })
  }

  return [
    { method: 'POST', path: '/api/auth/app-sign-in/start', handle: start },
    { method: 'POST', path: '/api/auth/app-sign-in/options', handle: ask },
    { method: 'POST', path: '/api/auth/app-sign-in/approve', handle: approve },
    { method: 'POST', path: '/api/auth/app-sign-in/finish', handle: finish },
  ]
}
