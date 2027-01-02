import { AuthError } from './client.ts'
import type { AuthClient } from './client.ts'
import type { ConnectReview, SessionUser } from './contract.ts'

/**
 * CLI나 앱의 연결을 승인하는 화면(`/connect#<요청>`)의 상태(ADR-0015). React 없이 돌고, `react.ts`의 `useConnect`가 잇는다.
 * 승인은 `approve`를 부른 때 한 번이다. 화면을 여러 번 그려도, 떠났다가 돌아와도 여기서는 다시 보내지 않는다.
 */

/** 승인하기 전에 보일 것. */
export type ConnectAsked<Details = unknown> = {
  /**
   * **프로그램이 스스로 적은 글이다. 사실인지 아무도 확인하지 않았다.** 화면의 말과 섞이지 않게 `<bdi>`로 떼어 그린다.
   * 비어 있을 수 있다.
   */
  claimed: { deviceName: string }
  /** 승인하는 계정. 이 사람이 아니면 서버가 거절한다. */
  user: SessionUser
  /** 서비스의 `connect.review`가 답한 것. */
  details: Details
  /** 터미널에도 나온 코드. 있으면 견주게 하고, 승인하면 숫자가 저절로 간다. 없으면 승인한 뒤 나오는 숫자를 사람이 옮긴다. */
  code: string | null
}

/** 본인 확인 창이 쓰는 것. `useConfirmation`이 주는 것과 모양이 같아 계정 보안의 창을 그대로 쓴다. */
export type ConnectConfirmation = {
  busy: boolean
  error: AuthError | null
  submit(proof: Parameters<AuthClient['confirm']>[0]): Promise<void>
  /** 누른 처리 안에서 바로 부른다. */
  submitPasskey(): Promise<void>
  cancel(): void
}

type Step<Details> =
  /** `checking`은 불러오는 중이다. 아무것도 누르게 하지 않는다. */
  | { step: 'checking' }
  /** 로그인 화면을 **이 자리에** 그리고, 로그인하면 `reload`를 부른다. 다른 주소로 보내면 무엇을 승인하려던 것인지 사라진다. */
  | { step: 'signed_out' }
  /** 승인할 것과 두 버튼. `accountChanged`면 보던 사이 계정이 바뀌었다고 알린다. */
  | { step: 'ask'; asked: ConnectAsked<Details>; accountChanged: boolean; approve(): Promise<void>; deny(): Promise<void> }
  /** 승인을 눌렀지만 본인 확인이 먼저다. 확인하면 누른 승인을 마저 보낸다. 서비스가 `confirm`을 켰을 때만 온다. */
  | { step: 'confirm'; asked: ConnectAsked<Details>; confirmation: ConnectConfirmation }
  /** 내 컴퓨터의 터미널로 보내는 중. 곧 이 탭이 터미널이 보인 화면으로 바뀐다. */
  | { step: 'sending' }
  /** 보냈는데 터미널에 닿지 못하고 돌아왔다. 숫자를 옮겨 적는 명령(`--no-browser`)을 알린다. */
  | { step: 'returned' }
  /** 옮겨 적을 숫자. `minutesLeft`는 1분마다만 바뀐다. */
  | { step: 'number'; number: string; user: SessionUser; minutesLeft: number }
  /** 이미 연결됐다. */
  | { step: 'connected' }
  | { step: 'denied' }
  /** 이 링크로는 더 할 수 있는 것이 없다. 까닭은 `error`에 있다. 프로그램에서 다시 시작한다. */
  | { step: 'expired' }
  /** 불러오지 못했거나 이 사람은 승인할 수 없다. `error`를 보이고 `reload`로 다시 불러온다. */
  | { step: 'failed' }

export type ConnectState<Details = unknown> = Step<Details> & {
  /** 보내는 중. 버튼을 막는다. */
  busy: boolean
  /** `ask`, `expired`, `failed`에서 보인다. `confirm`의 것은 `confirmation.error`에 있다. */
  error: AuthError | null
  /** 로그인한 뒤나 `failed`에서 다시 불러온다. */
  reload(): Promise<void>
}

/**
 * 이 탭이 터미널로 보냈다는 표시. 방문 기록의 상태(`history.state`)에 두어, 오류 화면에서 뒤로 왔을 때 무엇을 보일지 안다.
 * **무엇을 보냈는지는 적지 않는다.**
 */
const MARK = 'sillplateConnect'
type Sent = 'approved' | 'denied'

/** 숫자를 보내는 곳. 다른 모양이면 보내지 않는다. CSP가 `[::1]`을 적지 못해 그것도 받지 않는다. */
const LOOPBACK = /^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/
/** 폼을 보냈는데 이만큼 지나도 화면이 그대로면 가지 못한 것이다. */
const LEAVING_MS = 10_000
const TICK_MS = 5_000
/** 두 시계가 이만큼 어긋나면 잠들었다 깼거나 시계가 바뀌었다. */
const DRIFT_MS = 2_000

/** 지금 그리는 것. */
type View =
  | { step: 'checking' | 'signed_out' | 'returned' | 'connected' | 'denied' }
  | { step: 'sending'; sent: Sent }
  | { step: 'ask'; review: ConnectReview; accountChanged: boolean }
  | { step: 'confirm'; review: ConnectReview }
  | { step: 'number'; number: string; user: SessionUser }
  | { step: 'expired' | 'failed' }

export type ConnectScreen = {
  state(): ConnectState
  subscribe(listener: () => void): () => void
  /** 화면을 그린 뒤에 부른다. 돌려준 것을 부르면 멈추고, 다시 부르면 이어진다. */
  start(): () => void
  /** 열려 있는 화면에 새 링크를 붙여 넣었다. */
  open(request: string): void
}

/** `request`가 빈 글이면 링크 없이 열린 것이다. */
export function createConnectScreen(client: AuthClient, request: string): ConnectScreen {
  const listeners = new Set<() => void>()
  /** 앞에 보낸 것의 답을 버리는 번호. 링크가 바뀌거나, 그만두거나, 새로 누르면 오른다. */
  let turn = 0
  let busy = false
  let error: AuthError | null = null
  /** 마지막으로 보인 계정. */
  let shownUser: string | null = null
  let limit: { seconds: number; wall: number; steady: number } | null = null
  let timer: ReturnType<typeof setTimeout> | undefined

  const sentBefore = (): Sent | null => {
    const mark = (window.history.state as Record<string, unknown> | null)?.[MARK]
    return mark === 'approved' || mark === 'denied' ? mark : null
  }
  const afterSending = (sent: Sent): View => ({ step: sent === 'approved' ? 'returned' : 'denied' })
  const first = (): View => {
    if (request) return { step: 'checking' }
    const sent = sentBefore()
    if (sent) return afterSending(sent)
    error = client.errorFor('connect_expired')
    return { step: 'expired' }
  }

  let view = first()
  let minutesLeft = 0
  let snapshot = describe()

  function describe(): ConnectState {
    const more = { busy, error, reload }
    switch (view.step) {
      case 'ask':
        return { step: 'ask', asked: askedOf(view.review), accountChanged: view.accountChanged, approve, deny, ...more }
      case 'confirm': {
        const submitPasskey = () => confirm('passkey')
        return {
          step: 'confirm',
          asked: askedOf(view.review),
          confirmation: { busy, error, submit: confirm, submitPasskey, cancel },
          ...more,
        }
      }
      case 'number':
        return { step: 'number', number: view.number, user: view.user, minutesLeft, ...more }
      default:
        return { step: view.step, ...more }
    }
  }

  function show(next: View, problem: AuthError | null = null): void {
    view = next
    error = problem
    if (next.step !== 'ask' && next.step !== 'confirm' && next.step !== 'number') limit = null
    publish()
  }
  function publish(): void {
    snapshot = describe()
    for (const listener of listeners) listener()
  }

  const askedOf = ({ name, user, details, code }: ConnectReview): ConnectAsked => ({ claimed: { deviceName: name }, user, details, code })

  // 남은 시간은 서버가 준 초에서 흐른 만큼 뺀다. 이 컴퓨터의 시각은 보지 않으므로 틀려 있어도 맞는다.
  // 벽시계는 사람이 바꿀 수 있고, `performance.now`는 잠든 동안 멈추는 브라우저가 있다. 더 많이 흐른 쪽을 믿고, 어긋나면 서버에 묻는다.
  const passed = (from: { wall: number; steady: number }) => {
    const wall = Date.now() - from.wall
    const steady = performance.now() - from.steady
    return { ms: Math.max(wall, steady), drifted: Math.abs(wall - steady) > DRIFT_MS }
  }
  function countFrom(seconds: number): void {
    limit = { seconds, wall: Date.now(), steady: performance.now() }
    count()
  }
  function count(): void {
    clearTimeout(timer)
    if (!limit) return
    const { ms, drifted } = passed(limit)
    const left = limit.seconds * 1000 - ms
    if (left <= 0 || drifted) void refresh()
    timer = setTimeout(count, left > 0 ? Math.min(TICK_MS, left) : TICK_MS)
    const minutes = Math.max(1, Math.ceil(left / 60_000))
    if (minutes === minutesLeft) return
    minutesLeft = minutes
    if (view.step === 'number') publish()
  }

  /** 보던 것이 지금도 맞는지 서버에 다시 묻는다. 그대로면 화면을 바꾸지 않는다. */
  async function refresh(): Promise<void> {
    if (!busy && (view.step === 'ask' || view.step === 'confirm' || view.step === 'number')) await load({ quiet: true })
  }

  /** `quiet`면 보던 것을 둔 채 다시 묻는다. */
  async function load({ quiet = false } = {}): Promise<void> {
    const mine = turn
    let review: ConnectReview
    try {
      review = await client.reviewConnect(request)
    } catch (e) {
      if (mine === turn) failed(e, { quiet })
      return
    }
    if (mine === turn) reviewed(review)
  }

  function reviewed(review: ConnectReview): void {
    const changed = shownUser !== null && shownUser !== review.user.id
    shownUser = review.user.id
    if (review.status === 'connected' || review.status === 'denied') return show({ step: review.status })
    // 저절로 보내는 길에서 이미 승인했다. 다시 승인할 것이 없다.
    if (review.status === 'approved' && review.code !== null) return show({ step: 'returned' })
    if (view.step === 'number' && !changed && review.status === 'waiting') return end(client.errorFor('connect_expired'))
    const same = !changed && (view.step === 'number' || view.step === 'confirm')
    if (!same)
      show({ step: 'ask', review, accountChanged: changed || (view.step === 'ask' && view.accountChanged) }, changed ? null : error)
    countFrom(review.expiresIn)
  }

  const end = (problem: AuthError) => show({ step: 'expired' }, problem)

  /** `quiet`면 보던 것을 두고, 시간이 다 됐을 때만 끝낸다. */
  function failed(e: unknown, { quiet = false } = {}): void {
    if (!(e instanceof AuthError)) throw e // 코드의 잘못이다.
    if (e.kind === 'unauthenticated') return show({ step: 'signed_out' })
    if (e.kind === 'connect_expired' || e.kind === 'connect_code_exhausted') return end(e)
    if (!quiet) return show({ step: 'failed' }, e)
    // 서버에 닿지 못해도 시간이 지난 숫자를 계속 보이지 않는다.
    if (limit && passed(limit).ms >= limit.seconds * 1000) end(client.errorFor('connect_expired'))
  }

  async function reload(): Promise<void> {
    if (busy || !request) return
    turn++
    show({ step: 'checking' })
    await load()
  }

  /** 한 번에 하나만 보낸다. 기다리는 사이 링크가 바뀌거나 그만뒀으면 답을 버린다. */
  async function sending(work: (current: () => boolean) => Promise<void>): Promise<void> {
    if (busy) return
    const mine = ++turn
    busy = true
    error = null
    publish()
    try {
      await work(() => mine === turn)
    } finally {
      if (mine === turn) {
        busy = false
        publish()
      }
    }
  }

  async function approve(): Promise<void> {
    if (view.step !== 'ask') return
    const { review } = view
    await sending((current) => sendApproval(review, current))
  }

  async function sendApproval(review: ConnectReview, current: () => boolean): Promise<void> {
    let approval
    try {
      approval = await client.approveConnect(request, review.user.id)
    } catch (e) {
      if (!current()) return
      if (!(e instanceof AuthError)) throw e
      if (e.kind === 'confirmation_required') return show({ step: 'confirm', review })
      view = { step: 'ask', review, accountChanged: false }
      if (e.kind === 'account_changed') return load() // 지금 누구인지 다시 보인다.
      if (e.kind === 'unauthenticated' || e.kind === 'connect_expired' || e.kind === 'connect_code_exhausted') return failed(e)
      return show(view, e)
    }
    if (!current()) return
    const { code, tag, returnTo, user, expiresIn } = approval
    if (returnTo !== null) return deliver('approved', returnTo, { tag, code })
    show({ step: 'number', number: code, user })
    countFrom(expiresIn)
  }

  async function deny(): Promise<void> {
    if (view.step !== 'ask') return
    const { review } = view
    await sending(async (current) => {
      try {
        const { tag, returnTo } = await client.denyConnect(request)
        if (!current()) return
        if (returnTo === null) show({ step: 'denied' })
        else deliver('denied', returnTo, { tag, denied: '1' })
      } catch (e) {
        if (!current()) return
        if (e instanceof AuthError && !['unauthenticated', 'connect_expired', 'connect_code_exhausted'].includes(e.kind)) {
          return show({ step: 'ask', review, accountChanged: false }, e)
        }
        failed(e)
      }
    })
  }

  async function confirm(proof: Parameters<AuthClient['confirm']>[0] | 'passkey'): Promise<void> {
    if (view.step !== 'confirm') return
    const { review } = view
    await sending(async (current) => {
      try {
        await (proof === 'passkey' ? client.confirmWithPasskey() : client.confirm(proof))
      } catch (e) {
        if (!current()) return
        if (e instanceof AuthError && e.kind !== 'unauthenticated') return show({ step: 'confirm', review }, e)
        return failed(e)
      }
      if (current()) await sendApproval(review, current)
    })
  }

  function cancel(): void {
    if (view.step !== 'confirm') return
    turn++
    busy = false
    show({ step: 'ask', review: view.review, accountChanged: false })
  }

  /** 내 컴퓨터의 터미널로 보낸다. 주소가 아니라 폼의 본문이라 주소창과 방문 기록에 숫자가 남지 않는다. 숫자를 상태에도 두지 않는다. */
  function deliver(sent: Sent, returnTo: string, fields: Record<string, string>): void {
    if (!LOOPBACK.test(returnTo)) return show(afterSending(sent))
    window.history.replaceState({ ...(window.history.state as object | null), [MARK]: sent }, '')
    show({ step: 'sending', sent })
    const form = document.createElement('form')
    form.method = 'POST'
    form.action = returnTo
    form.hidden = true
    for (const [name, value] of Object.entries(fields)) {
      const input = document.createElement('input')
      input.type = 'hidden'
      input.name = name
      input.value = value
      form.append(input)
    }
    document.body.append(form)
    form.submit()
    form.remove()
    clearTimeout(timer)
    timer = setTimeout(stayed, LEAVING_MS)
  }
  /** 보냈는데 이 화면에 그대로 있다. */
  function stayed(): void {
    if (view.step === 'sending') show(afterSending(view.sent))
  }

  const onBlocked = (event: SecurityPolicyViolationEvent) => {
    if (event.effectiveDirective === 'form-action') stayed()
  }
  // 떠나는 화면을 브라우저가 통째로 간직했다가 뒤로 올 때 그대로 보인다. 간직하기 전에 숫자를 지운다.
  const onLeave = () => {
    if (view.step === 'number') show({ step: 'checking' })
  }
  const onReturn = (event: PageTransitionEvent) => {
    if (!event.persisted) return
    stayed()
    if (view.step === 'checking') void load()
    else void refresh()
  }
  const onVisible = () => {
    if (document.visibilityState === 'visible') void refresh()
  }

  return {
    state: () => snapshot,
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    start() {
      window.addEventListener('pagehide', onLeave)
      window.addEventListener('pageshow', onReturn)
      document.addEventListener('visibilitychange', onVisible)
      document.addEventListener('securitypolicyviolation', onBlocked)
      if (view.step === 'checking') void load()
      return () => {
        turn++
        busy = false
        clearTimeout(timer)
        window.removeEventListener('pagehide', onLeave)
        window.removeEventListener('pageshow', onReturn)
        document.removeEventListener('visibilitychange', onVisible)
        document.removeEventListener('securitypolicyviolation', onBlocked)
      }
    },
    open(next) {
      turn++
      busy = false
      request = next
      shownUser = null
      show({ step: 'checking' })
      void load()
    },
  }
}
