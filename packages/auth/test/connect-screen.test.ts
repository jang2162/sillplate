// @vitest-environment jsdom
/** CLI나 앱의 연결을 승인하는 화면의 상태. 서버는 흉내 낸다. 진짜 서버와 맞는지는 `client.test.ts`가 본다. */
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { ConnectApproval, ConnectReview } from '../src/contract.ts'
import { AuthError, useConnect } from '../src/react.ts'
import type { AuthClient, ConnectState } from '../src/react.ts'

const MINA = { id: 'u1', username: 'mina', name: 'mina', email: null, role: 'admin' as const }
const JUN = { ...MINA, id: 'u2', username: 'jun', name: 'jun' }
const REQUEST = 'request-1'
const LOOPBACK = 'http://127.0.0.1:53121'
const WAITING: ConnectReview = {
  status: 'waiting',
  name: 'build-server',
  code: null,
  user: MINA,
  details: { scope: 'write' },
  expiresIn: 600,
}
const APPROVAL: ConnectApproval = { code: '482913', tag: 'tag-1', returnTo: null, user: MINA, expiresIn: 300 }

type Connect = Pick<AuthClient, 'reviewConnect' | 'approveConnect' | 'denyConnect' | 'confirm' | 'confirmWithPasskey'>
const fail = (kind: AuthError['kind'], message: string = kind) => Promise.reject(new AuthError(kind, message, { status: 400 }))

const open = (path: string, state: unknown = { router: 1 }) => window.history.replaceState(state, '', path)
const paste = (hash: string) =>
  act(async () => {
    window.location.hash = hash
    await new Promise((resolve) => setTimeout(resolve, 0))
    window.dispatchEvent(new HashChangeEvent('hashchange'))
  })

/** 폼으로 떠난 것들. jsdom은 떠나지 못한다. */
let left: { action: string; method: string; fields: Record<string, string> }[] = []
beforeEach(() => {
  left = []
  vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(function (this: HTMLFormElement) {
    left.push({ action: this.action, method: this.method, fields: Object.fromEntries(new FormData(this)) as Record<string, string> })
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  open('/', null)
})

/** 부르지 않기로 한 것을 부르면 시험이 떨어진다. */
function screen(methods: Partial<Connect>, { strict = false, path = `/connect#${REQUEST}` } = {}) {
  if (path) open(path)
  const client = new Proxy(methods, {
    get: (target, name) => {
      if (name === 'errorFor') return (kind: AuthError['kind']) => new AuthError(kind, kind)
      const method = target[name as keyof Connect]
      if (!method) throw new Error(`unexpected call: ${String(name)}`)
      return method
    },
  }) as unknown as AuthClient
  const hook = renderHook(() => useConnect<{ scope: string }>({ client }), { wrapper: strict ? StrictMode : undefined })
  const at = <S extends ConnectState['step']>(step: S) => {
    expect(hook.result.current.step).toBe(step)
    return hook.result.current as Extract<ConnectState<{ scope: string }>, { step: S }>
  }
  const reach = async <S extends ConnectState['step']>(step: S) => {
    await waitFor(() => at(step))
    return at(step)
  }
  return { ...hook, at, reach }
}

describe('the approval screen', () => {
  it.each([false, true])('shows what would be approved and waits for the person (strict mode: %s)', async (strict) => {
    const reviewConnect = vi.fn(async () => WAITING)
    const s = screen({ reviewConnect }, { strict })
    s.at('checking')
    const { asked, accountChanged, busy, error } = await s.reach('ask')
    expect({ asked, accountChanged, busy, error }).toEqual({
      asked: { claimed: { deviceName: 'build-server' }, user: MINA, details: { scope: 'write' }, code: null },
      accountChanged: false,
      busy: false,
      error: null,
    })
    expect(reviewConnect).toHaveBeenCalledWith(REQUEST)
    expect(window.location.href).not.toContain(REQUEST)
    expect(window.history.state).toEqual({ router: 1 })
  })

  it.each([false, true])('approves once however often it is pressed or drawn (strict mode: %s)', async (strict) => {
    const answer = Promise.withResolvers<ConnectApproval>()
    const approveConnect = vi.fn(() => answer.promise)
    const s = screen({ reviewConnect: async () => WAITING, approveConnect }, { strict })
    const { approve } = await s.reach('ask')
    act(() => {
      void approve()
      void approve()
    })
    expect(s.at('ask').busy).toBe(true)
    s.rerender()
    act(() => void s.at('ask').approve())
    await act(async () => answer.resolve(APPROVAL))
    expect(s.at('number')).toMatchObject({ number: '482913', user: MINA, minutesLeft: 5, busy: false })
    act(() => void approve()) // 앞 화면의 버튼이 늦게 눌렸다.
    expect(approveConnect.mock.calls).toEqual([[REQUEST, MINA.id]])
    expect(left).toEqual([])
  })

  it('asks for the sign-in first, and keeps what was to be approved', async () => {
    const reviewConnect = vi
      .fn<Connect['reviewConnect']>()
      .mockImplementationOnce(() => fail('unauthenticated'))
      .mockResolvedValue(WAITING)
    const s = screen({ reviewConnect })
    const { reload } = await s.reach('signed_out')
    await act(reload)
    expect(s.at('ask').accountChanged).toBe(false)
    expect(reviewConnect.mock.calls).toEqual([[REQUEST], [REQUEST]])
  })

  it('tells why it cannot be approved, and tries again when asked', async () => {
    for (const kind of ['too_many_attempts', 'offline', 'unexpected'] as const) {
      const reviewConnect = vi
        .fn<Connect['reviewConnect']>()
        .mockImplementationOnce(() => fail(kind))
        .mockResolvedValue(WAITING)
      const s = screen({ reviewConnect })
      const { reload, error } = await s.reach('failed')
      expect(error?.kind).toBe(kind)
      await act(reload)
      s.at('ask')
      s.unmount()
    }
  })

  it('stays with the reason when approving or denying did not go through', async () => {
    const approveConnect = vi.fn(() => fail('too_many_attempts'))
    const s = screen({ reviewConnect: async () => WAITING, approveConnect, denyConnect: () => fail('offline') })
    await s.reach('ask')
    await act(() => s.at('ask').approve())
    expect(s.at('ask')).toMatchObject({ busy: false, error: { kind: 'too_many_attempts' } })
    await act(() => s.at('ask').deny())
    expect(s.at('ask')).toMatchObject({ busy: false, error: { kind: 'offline' } })
  })

  it.each([
    ['connected', 'connected'],
    ['denied', 'denied'],
  ] as const)('says so when it was already %s', async (status, step) => {
    await screen({ reviewConnect: async () => ({ ...WAITING, status }) }).reach(step)
  })

  it.each(['connect_expired', 'connect_code_exhausted'] as const)('is over with %s', async (kind) => {
    expect((await screen({ reviewConnect: () => fail(kind) }).reach('expired')).error?.kind).toBe(kind)
    const s = screen({ reviewConnect: async () => WAITING, approveConnect: () => fail(kind) })
    await s.reach('ask')
    await act(() => s.at('ask').approve())
    expect(s.at('expired').error?.kind).toBe(kind)
  })

  it('is over when it is opened without a link', () => {
    expect(screen({}, { path: '/connect' }).at('expired').error?.kind).toBe('connect_expired')
  })

  it('denies, and the number way needs nothing more', async () => {
    const denyConnect = vi.fn(async () => ({ tag: 'tag-1', returnTo: null }))
    const s = screen({ reviewConnect: async () => WAITING, denyConnect })
    await s.reach('ask')
    await act(() => s.at('ask').deny())
    s.at('denied')
    expect(denyConnect.mock.calls).toEqual([[REQUEST]])
  })

  it('shows a new link pasted into the open page, and never the answer of the old one', async () => {
    const old = Promise.withResolvers<ConnectApproval>()
    const reviewConnect = vi.fn(async (request: string) => ({ ...WAITING, name: request }))
    const approveConnect = vi.fn(() => old.promise)
    const s = screen({ reviewConnect, approveConnect })
    await s.reach('ask')
    act(() => void s.at('ask').approve())
    await paste('request-2')
    expect((await s.reach('ask')).asked.claimed.deviceName).toBe('request-2')
    await act(async () => old.resolve(APPROVAL))
    expect(s.at('ask')).toMatchObject({ busy: false, asked: { claimed: { deviceName: 'request-2' } } })
    expect(window.location.hash).toBe('')
  })
})

describe('the account', () => {
  it('that changed in another tab is shown again instead of being approved', async () => {
    const reviewConnect = vi
      .fn<Connect['reviewConnect']>()
      .mockResolvedValueOnce(WAITING)
      .mockResolvedValue({ ...WAITING, user: JUN })
    const approveConnect = vi
      .fn<Connect['approveConnect']>()
      .mockImplementationOnce(() => fail('account_changed'))
      .mockResolvedValue({ ...APPROVAL, user: JUN })
    const s = screen({ reviewConnect, approveConnect })
    await s.reach('ask')
    await act(() => s.at('ask').approve())
    expect(s.at('ask')).toMatchObject({ accountChanged: true, asked: { user: JUN }, error: null, busy: false })
    await act(() => s.at('ask').approve())
    expect(s.at('number').user).toEqual(JUN)
    expect(approveConnect.mock.calls).toEqual([
      [REQUEST, MINA.id],
      [REQUEST, JUN.id],
    ])
  })

  it('that changed is not left on the screen when the new one cannot be loaded', async () => {
    const reviewConnect = vi
      .fn<Connect['reviewConnect']>()
      .mockResolvedValueOnce(WAITING)
      .mockImplementation(() => fail('offline'))
    const s = screen({ reviewConnect, approveConnect: () => fail('account_changed') })
    await s.reach('ask')
    await act(() => s.at('ask').approve())
    expect(s.at('failed').error?.kind).toBe('offline')
  })

  it('that signed out in another tab has to sign in again, and another one is pointed out', async () => {
    const reviewConnect = vi
      .fn<Connect['reviewConnect']>()
      .mockResolvedValueOnce(WAITING)
      .mockResolvedValue({ ...WAITING, user: JUN })
    const s = screen({ reviewConnect, approveConnect: () => fail('unauthenticated') })
    await s.reach('ask')
    await act(() => s.at('ask').approve())
    await act(s.at('signed_out').reload)
    expect(s.at('ask')).toMatchObject({ accountChanged: true, asked: { user: JUN } })
  })

  it('is looked up again when the person comes back to the tab', async () => {
    const reviewConnect = vi
      .fn<Connect['reviewConnect']>()
      .mockResolvedValueOnce(WAITING)
      .mockResolvedValueOnce({ ...WAITING, user: JUN })
      .mockResolvedValueOnce({ ...WAITING, user: JUN })
      .mockImplementationOnce(() => fail('offline'))
      .mockImplementation(() => fail('unauthenticated'))
    const s = screen({ reviewConnect })
    await s.reach('ask')
    const comeBack = () => act(async () => void document.dispatchEvent(new Event('visibilitychange')))
    await comeBack()
    expect(s.at('ask')).toMatchObject({ accountChanged: true, asked: { user: JUN } })
    await comeBack() // 한 번 알린 것은 승인할 때까지 남는다.
    expect(s.at('ask').accountChanged).toBe(true)
    await comeBack() // 잠깐 닿지 못한 것으로 화면을 치우지 않는다.
    s.at('ask')
    await comeBack()
    s.at('signed_out')
  })
})

describe('confirming who it is', () => {
  it('sends the approval that was pressed, once, after the person is confirmed', async () => {
    const approveConnect = vi
      .fn<Connect['approveConnect']>()
      .mockImplementationOnce(() => fail('confirmation_required'))
      .mockResolvedValue(APPROVAL)
    const confirm = vi
      .fn<Connect['confirm']>()
      .mockImplementationOnce(() => fail('invalid_credentials'))
      .mockResolvedValue()
    const s = screen({ reviewConnect: async () => WAITING, approveConnect, confirm })
    await s.reach('ask')
    await act(() => s.at('ask').approve())
    expect(s.at('confirm')).toMatchObject({ asked: { user: MINA }, confirmation: { busy: false, error: null } })
    await act(() => s.at('confirm').confirmation.submit({ password: 'wrong' }))
    expect(s.at('confirm').confirmation.error?.kind).toBe('invalid_credentials')
    expect(approveConnect).toHaveBeenCalledTimes(1)
    await act(() => s.at('confirm').confirmation.submit({ password: 'right', code: '123456' }))
    s.at('number')
    expect(approveConnect.mock.calls).toEqual([
      [REQUEST, MINA.id],
      [REQUEST, MINA.id],
    ])
  })

  it('works with a passkey, goes back when given up, and drops an approval that comes after that', async () => {
    const late = Promise.withResolvers<void>()
    const confirmWithPasskey = vi.fn<Connect['confirmWithPasskey']>().mockImplementationOnce(() => late.promise)
    const approveConnect = vi.fn<Connect['approveConnect']>(() => fail('confirmation_required'))
    const s = screen({ reviewConnect: async () => WAITING, approveConnect, confirmWithPasskey })
    await s.reach('ask')
    await act(() => s.at('ask').approve())
    act(() => void s.at('confirm').confirmation.submitPasskey())
    expect(s.at('confirm').confirmation.busy).toBe(true)
    act(() => s.at('confirm').confirmation.cancel())
    expect(s.at('ask')).toMatchObject({ busy: false, error: null })
    await act(async () => late.resolve())
    s.at('ask')
    expect(approveConnect).toHaveBeenCalledTimes(1)
  })

  it('asks for the sign-in when there is nobody left to confirm', async () => {
    const s = screen({
      reviewConnect: async () => WAITING,
      approveConnect: () => fail('confirmation_required'),
      confirm: () => fail('unauthenticated'),
    })
    await s.reach('ask')
    await act(() => s.at('ask').approve())
    await act(() => s.at('confirm').confirmation.submit({ password: 'x' }))
    s.at('signed_out')
  })
})

describe('the terminal on this computer', () => {
  const review = { ...WAITING, code: 'K7QF-2M9T' }
  const approved = { ...APPROVAL, returnTo: LOOPBACK }

  it('gets the number in the body of a form, and the screen never holds it', async () => {
    const s = screen({ reviewConnect: async () => review, approveConnect: async () => approved })
    expect((await s.reach('ask')).asked.code).toBe('K7QF-2M9T')
    await act(() => s.at('ask').approve())
    s.at('sending')
    expect(left).toEqual([{ action: `${LOOPBACK}/`, method: 'post', fields: { tag: 'tag-1', code: '482913' } }])
    expect(JSON.stringify(s.result.current)).not.toContain('482913')
    expect(document.documentElement.outerHTML).not.toContain('482913')
    expect(window.history.state).toEqual({ router: 1, sillplateConnect: 'approved' })
  })

  it('hears of a refusal too', async () => {
    const s = screen({ reviewConnect: async () => review, denyConnect: async () => ({ tag: 'tag-1', returnTo: LOOPBACK }) })
    await s.reach('ask')
    await act(() => s.at('ask').deny())
    expect(left).toEqual([{ action: `${LOOPBACK}/`, method: 'post', fields: { tag: 'tag-1', denied: '1' } }])
  })

  it.each([
    'http://[::1]:53121',
    'http://localhost:53121',
    'https://127.0.0.1:53121',
    'http://127.0.0.1',
    'http://127.0.0.1:53121/path',
    'http://127.0.0.1:53121@evil.example',
    'http://127.0.0.1:53121.evil.example',
    'http://evil.example/http://127.0.0.1:53121',
    'javascript:alert(1)',
    ' http://127.0.0.1:53121',
    'http://127.0.0.1:53121\n',
  ])('never sends anything to %j', async (returnTo) => {
    const s = screen({ reviewConnect: async () => review, approveConnect: async () => ({ ...approved, returnTo }) })
    await s.reach('ask')
    await act(() => s.at('ask').approve())
    s.at('returned')
    expect(left).toEqual([])
  })

  it.each([
    ['approved', 'returned'],
    ['denied', 'denied'],
  ] as const)('could not be reached: coming back after it was %s', async (sent, step) => {
    // 새로 읽힌 화면. 무엇을 승인하려 했는지는 남아 있지 않다.
    open('/connect', { router: 1, sillplateConnect: sent })
    screen({}, { path: '' }).at(step)
  })

  it('could not be reached: the browser kept the page, blocked the form or simply stayed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    onTestFinished(() => void vi.useRealTimers())
    const ways: (() => unknown)[] = [
      () => window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true })),
      () => document.dispatchEvent(Object.assign(new Event('securitypolicyviolation'), { effectiveDirective: 'form-action' })),
      () => vi.advanceTimersByTime(10_000),
    ]
    for (const way of ways) {
      const s = screen({ reviewConnect: async () => review, approveConnect: async () => approved })
      await act(() => vi.advanceTimersByTimeAsync(0))
      await act(() => s.at('ask').approve())
      act(() => void document.dispatchEvent(Object.assign(new Event('securitypolicyviolation'), { effectiveDirective: 'img-src' })))
      s.at('sending')
      act(() => void way())
      s.at('returned')
      s.unmount()
    }
  })

  it('is not asked to approve again when the number is already on its way', async () => {
    await screen({ reviewConnect: async () => ({ ...review, status: 'approved' }) }).reach('returned')
  })
})

describe('the number', () => {
  /** 숫자가 보이는 데까지. 시계는 손으로 민다. */
  async function shown(reviewConnect = vi.fn<Connect['reviewConnect']>().mockResolvedValueOnce(WAITING)) {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
    onTestFinished(() => void vi.useRealTimers())
    const s = screen({ reviewConnect, approveConnect: async () => APPROVAL })
    await act(() => vi.advanceTimersByTimeAsync(0))
    await act(() => s.at('ask').approve())
    s.at('number')
    return { ...s, reviewConnect, pass: (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms)) }
  }
  const approved = (expiresIn: number): ConnectReview => ({ ...WAITING, status: 'approved', expiresIn })

  it('counts minutes, not seconds, and is gone when the server says so', async () => {
    const s = await shown()
    for (let minute = 5; minute > 0; minute--) {
      expect(s.at('number').minutesLeft).toBe(minute)
      const before = s.result.current
      await s.pass(50_000)
      expect(s.result.current).toBe(before) // 초마다 다시 그리면 낭독기가 초마다 읽는다.
      if (minute > 1) await s.pass(10_000)
    }
    s.reviewConnect.mockImplementation(() => fail('connect_expired'))
    await s.pass(10_000)
    expect(s.at('expired').error?.kind).toBe('connect_expired')
    expect(JSON.stringify(s.result.current)).not.toContain('482913')
  })

  it('is gone in time even when the server cannot be asked', async () => {
    const s = await shown()
    s.reviewConnect.mockImplementation(() => fail('offline'))
    await s.pass(299_000)
    s.at('number')
    await s.pass(1_000)
    expect(s.at('expired').error?.kind).toBe('connect_expired')
  })

  it('does not trust a clock that jumped: it asks the server how long is left', async () => {
    const s = await shown()
    // 사람이 시계를 한 시간 앞으로 돌렸다.
    s.reviewConnect.mockResolvedValue(approved(290))
    vi.setSystemTime(Date.now() + 3_600_000)
    await s.pass(5_000)
    expect(s.at('number').minutesLeft).toBe(5)
    // 한 시간 뒤로 돌렸다.
    s.reviewConnect.mockResolvedValue(approved(100))
    vi.setSystemTime(Date.now() - 7_200_000)
    await s.pass(5_000)
    expect(s.at('number').minutesLeft).toBe(2)
    await s.pass(60_000)
    expect(s.at('number').minutesLeft).toBe(1)
  })

  it('is gone in time when the clock was turned back and the server cannot be asked', async () => {
    const s = await shown()
    s.reviewConnect.mockImplementation(() => fail('offline'))
    vi.setSystemTime(Date.now() - 3_600_000)
    await s.pass(299_000)
    s.at('number')
    await s.pass(5_000)
    s.at('expired')
  })

  it('is not asked about any more once the page is closed', async () => {
    const late = Promise.withResolvers<ConnectReview>()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
    onTestFinished(() => void vi.useRealTimers())
    const reviewConnect = vi.fn(() => late.promise)
    screen({ reviewConnect }).unmount()
    late.resolve({ ...WAITING, expiresIn: 1 })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(reviewConnect).toHaveBeenCalledTimes(1)
  })

  it('is gone after the computer slept through its time', async () => {
    const s = await shown()
    s.reviewConnect.mockImplementation(() => fail('connect_expired'))
    // 잠든 동안 타이머와 `performance.now`는 멈추고 벽시계만 흐른다.
    vi.setSystemTime(Date.now() + 600_000)
    await s.pass(5_000)
    s.at('expired')
  })

  it('is taken off the page before the browser keeps it, and a new one needs a new press', async () => {
    const s = await shown()
    s.reviewConnect.mockResolvedValue(approved(200))
    act(() => void window.dispatchEvent(new Event('pagehide')))
    s.at('checking')
    await act(async () => void window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true })))
    expect(s.at('ask')).toMatchObject({ busy: false, accountChanged: false })
  })

  it('is gone when somebody else is signed in now, or when its session ended', async () => {
    const s = await shown()
    s.reviewConnect.mockResolvedValue({ ...WAITING, user: JUN })
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')))
    expect(s.at('ask')).toMatchObject({ accountChanged: true, asked: { user: JUN } })
    s.unmount()
    const t = await shown()
    t.reviewConnect.mockResolvedValue(WAITING) // 같은 사람이 다시 로그인했다. 앞 숫자는 통하지 않는다.
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')))
    t.at('expired')
  })

  it('turns into "connected" when the program is done', async () => {
    const s = await shown()
    s.reviewConnect.mockResolvedValue({ ...WAITING, status: 'connected' })
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')))
    s.at('connected')
  })

  it('and the link stay out of the address, the history, the storage and the console', async () => {
    const consoles = (['log', 'info', 'warn', 'error', 'debug'] as const).map((name) => vi.spyOn(console, name))
    const writes = vi.spyOn(Storage.prototype, 'setItem')
    const states = [vi.spyOn(window.history, 'replaceState'), vi.spyOn(window.history, 'pushState')]
    const s = await shown()
    act(() => void window.dispatchEvent(new Event('pagehide')))
    s.unmount()
    expect(writes).not.toHaveBeenCalled()
    for (const spy of consoles) expect(spy).not.toHaveBeenCalled()
    // 시험이 화면을 여는 첫 번째 것에만 링크가 있다.
    const written = JSON.stringify(states.flatMap((spy) => spy.mock.calls.slice(spy === states[0] ? 1 : 0)))
    expect(written).not.toMatch(/482913|request-1/)
    expect(window.location.href + document.cookie).not.toMatch(/482913|request-1/)
  })
})
