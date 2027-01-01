// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AuthError,
  useAuthConfig,
  useAuthRequest,
  useConfirmation,
  useEnrollment,
  useRecovery,
  useSecurity,
  useSetup,
  useSignIn,
} from '../src/react.ts'
import type { AuthClient, AuthErrorKind, AuthPageConfig, SecurityOverview, SignedIn } from '../src/react.ts'

const KEY = '7KQ2M-9TX4C-HB6RN-3WYPD'
const USER = { id: 'u1', username: 'mina', name: 'mina', email: null, role: 'admin' as const }
const SIGNED_IN: SignedIn = { status: 'signed_in', user: USER }
const INPUT = { organizationName: '우리 팀', username: 'mina', password: 'correct horse battery staple' }

const config = (previousToken = false): AuthPageConfig => ({
  publicUrl: 'http://localhost:3000',
  setup: { required: true, signInPolicies: ['password'], previousToken },
  methods: ['password'],
  secondFactors: [],
  singleAccount: false,
})

const fail = (kind: AuthErrorKind, fields: Record<string, string> = {}) =>
  Promise.reject(new AuthError(kind, kind, { status: kind === 'offline' ? undefined : 400, fields }))

/** 부른 것만 준다. 나머지를 부르면 시험이 떨어진다. */
function fake(methods: Partial<AuthClient>): AuthClient {
  return new Proxy(methods, {
    get: (target, name) => {
      const method = target[name as keyof AuthClient]
      if (!method) throw new Error(`unexpected call: ${String(name)}`)
      return method
    },
  }) as AuthClient
}

/** 손으로 끝내는 약속. 보내는 중의 화면을 볼 때 쓴다. */
function pending<T>() {
  let settle!: { resolve(value: T): void; reject(e: unknown): void }
  const promise = new Promise<T>((resolve, reject) => (settle = { resolve, reject }))
  return { promise, ...settle }
}

const open = (path: string) => window.history.replaceState({ router: 1 }, '', path)
/** 열려 있는 화면의 주소창에 새 링크를 붙여 넣는다. 화면은 다시 열리지 않는다. */
const paste = (hash: string) =>
  act(async () => {
    window.location.hash = hash
    await new Promise((resolve) => setTimeout(resolve, 0))
    window.dispatchEvent(new HashChangeEvent('hashchange'))
  })

afterEach(() => {
  cleanup()
  open('/')
})

describe('useAuthConfig', () => {
  it('moves an http page to https with its key and never says it is ready', async () => {
    open(`/setup#${KEY}`)
    const moveTo = vi.fn()
    const client = fake({ config: async () => ({ ...config(), publicUrl: 'https://stamp.example.com' }) })
    const { result } = renderHook(() => useAuthConfig({ client, moveTo }))
    await waitFor(() => expect(moveTo).toHaveBeenCalledWith(`https://stamp.example.com/setup#${KEY}`))
    expect(result.current).toEqual({ status: 'loading' })
    expect(window.location.hash).toBe(`#${KEY}`)
  })

  it('is ready on a server whose public address is http', async () => {
    const moveTo = vi.fn()
    const { result } = renderHook(() => useAuthConfig({ client: fake({ config: async () => config() }), moveTo }))
    await waitFor(() => expect(result.current).toEqual({ status: 'ready', config: config() }))
    expect(moveTo).not.toHaveBeenCalled()
  })

  it('can be asked again after a failure', async () => {
    const ask = vi
      .fn<AuthClient['config']>()
      .mockImplementationOnce(() => fail('offline'))
      .mockResolvedValue(config())
    const client = fake({ config: ask })
    const { result } = renderHook(() => useAuthConfig({ client }))
    await waitFor(() => expect(result.current).toMatchObject({ status: 'failed', error: { kind: 'offline' } }))
    act(() => (result.current as { retry(): void }).retry())
    await waitFor(() => expect(result.current.status).toBe('ready'))
  })
})

describe('useSetup', () => {
  function start(methods: Partial<AuthClient>, opts: { adopted?: boolean; strict?: boolean } = {}) {
    const onDone = vi.fn()
    const onAlreadyDone = vi.fn()
    const client = fake(methods)
    const page = config(opts.adopted)
    const hook = renderHook(() => useSetup({ config: page, client, onDone, onAlreadyDone }), {
      wrapper: opts.strict ? StrictMode : undefined,
    })
    return { ...hook, onDone, onAlreadyDone }
  }

  it.each([false, true])('takes the key from the link, hides it and keeps it for the form (strict mode: %s)', async (strict) => {
    open(`/setup?lang=ko#${KEY}`)
    const checkSetup = vi.fn(async () => undefined)
    const finishSetup = vi.fn(async () => SIGNED_IN)
    const { result, onDone } = start({ checkSetup, finishSetup }, { strict })
    expect(result.current.step).toBe('checking')
    expect(window.location.href).toBe(`${window.location.origin}/setup?lang=ko`)
    expect(window.history.state).toEqual({ router: 1 })
    await waitFor(() => expect(result.current).toMatchObject({ step: 'form', asksProof: false, error: null }))
    expect(checkSetup).toHaveBeenCalledWith({ key: KEY })

    await act(() => result.current.submit(INPUT))
    expect(finishSetup).toHaveBeenCalledExactlyOnceWith({ key: KEY }, INPUT)
    expect(onDone).toHaveBeenCalledExactlyOnceWith(USER)
  })

  it('asks for the key when the page was opened without a link', async () => {
    const checkSetup = vi
      .fn<AuthClient['checkSetup']>()
      .mockImplementationOnce(() => fail('setup_key_invalid'))
      .mockResolvedValue()
    const { result } = start({ checkSetup })
    expect(result.current).toMatchObject({ step: 'key', asksProof: false, error: null })
    await act(() => result.current.submitKey('wrong'))
    expect(result.current).toMatchObject({ step: 'key', rejectedKey: 'wrong', error: { kind: 'setup_key_invalid' } })
    await act(() => result.current.submitKey(KEY))
    expect(result.current).toMatchObject({ step: 'form', asksProof: false, error: null })
  })

  it('shows the way out of an expired link, and takes the new link pasted into the same tab', async () => {
    open(`/setup#${KEY}`)
    const checkSetup = vi.fn(async (proof: object) => ('key' in proof && proof.key === KEY ? fail('setup_key_expired') : undefined))
    const { result } = start({ checkSetup })
    await waitFor(() => expect(result.current.step).toBe('expired'))
    await paste('#NEWKE-YNEWK-EYNEW-KEYNE')
    await waitFor(() => expect(result.current.step).toBe('form'))
    expect(checkSetup).toHaveBeenLastCalledWith({ key: 'NEWKE-YNEWK-EYNEW-KEYNE' })
    expect(window.location.hash).toBe('')
  })

  it('keeps the key when the server could not be reached', async () => {
    open(`/setup#${KEY}`)
    const { result } = start({ checkSetup: () => fail('offline') })
    await waitFor(() => expect(result.current).toMatchObject({ step: 'key', rejectedKey: KEY, error: { kind: 'offline' } }))
  })

  it('leaves for the sign-in when somebody else finished first', async () => {
    open(`/setup#${KEY}`)
    const { onAlreadyDone, onDone } = start({ checkSetup: () => fail('setup_completed') })
    await waitFor(() => expect(onAlreadyDone).toHaveBeenCalledOnce())
    expect(onDone).not.toHaveBeenCalled()
  })

  it('keeps the form when only a field was wrong, and asks for the key again when it was replaced', async () => {
    open(`/setup#${KEY}`)
    const finishSetup = vi
      .fn<AuthClient['finishSetup']>()
      .mockImplementationOnce(() => fail('validation_failed', { password: '12자 이상' }))
      .mockImplementationOnce(() => fail('setup_key_invalid'))
    const { result } = start({ checkSetup: async () => undefined, finishSetup })
    await waitFor(() => expect(result.current.step).toBe('form'))
    await act(() => result.current.submit(INPUT))
    expect(result.current).toMatchObject({ step: 'form', asksProof: false, error: { fields: { password: '12자 이상' } } })
    await act(() => result.current.submit(INPUT))
    expect(result.current).toMatchObject({ step: 'key', rejectedKey: KEY, error: { kind: 'setup_key_invalid' } })
  })

  it('sends once however often the button is pressed', async () => {
    open(`/setup#${KEY}`)
    const answer = pending<SignedIn>()
    const finishSetup = vi.fn(() => answer.promise)
    const { result } = start({ checkSetup: async () => undefined, finishSetup })
    await waitFor(() => expect(result.current.step).toBe('form'))
    act(() => {
      void result.current.submit(INPUT)
      void result.current.submit(INPUT)
    })
    expect(result.current.busy).toBe(true)
    await act(async () => answer.resolve(SIGNED_IN))
    expect(result.current.busy).toBe(false)
    expect(finishSetup).toHaveBeenCalledOnce()
  })

  it('is not done when the server wants a second factor first', async () => {
    open(`/setup#${KEY}`)
    const finishSetup = async () => ({ status: 'second_factor_setup_required' as const, methods: ['totp' as const, 'passkey' as const] })
    const { result, onDone } = start({ checkSetup: async () => undefined, finishSetup })
    await waitFor(() => expect(result.current.step).toBe('form'))
    await act(() => result.current.submit({ ...INPUT, signInPolicy: 'password_and_second_factor' }))
    expect(result.current).toMatchObject({ step: 'enroll', methods: ['totp', 'passkey'], asksProof: false, busy: false, error: null })
    expect(onDone).not.toHaveBeenCalled()
  })

  describe('on a server that had an admin token', () => {
    it('asks for the token and the account together, and takes the key in the same box', async () => {
      const finishSetup = vi
        .fn<AuthClient['finishSetup']>()
        .mockImplementationOnce(() => fail('previous_token_invalid'))
        .mockResolvedValue(SIGNED_IN)
      const { result, onDone } = start({ finishSetup }, { adopted: true })
      expect(result.current).toMatchObject({ step: 'form', asksProof: true, error: null })
      await act(() => result.current.submit({ ...INPUT, proof: ' old-admin-token-of-32-characters ' }))
      expect(finishSetup).toHaveBeenLastCalledWith({ previousToken: 'old-admin-token-of-32-characters' }, INPUT)
      expect(result.current).toMatchObject({ step: 'form', asksProof: true, error: { kind: 'previous_token_invalid' } })
      await act(() => result.current.submit({ ...INPUT, proof: KEY.toLowerCase() }))
      expect(finishSetup).toHaveBeenLastCalledWith({ key: KEY.toLowerCase() }, INPUT)
      expect(onDone).toHaveBeenCalledOnce()
    })

    it('does not ask for it when the link already proved it, and asks after the link expired', async () => {
      open(`/setup#${KEY}`)
      const good = start({ checkSetup: async () => undefined }, { adopted: true })
      await waitFor(() => expect(good.result.current).toMatchObject({ step: 'form', asksProof: false }))
      good.unmount()
      open(`/setup#${KEY}`)
      const late = start({ checkSetup: () => fail('setup_key_expired') }, { adopted: true })
      await waitFor(() =>
        expect(late.result.current).toMatchObject({ step: 'form', asksProof: true, error: { kind: 'setup_key_expired' } }),
      )
    })
  })
})

describe('useRecovery', () => {
  it('goes from the link to a new password', async () => {
    open(`/recover#${KEY}`)
    const recover = vi
      .fn<AuthClient['recover']>()
      .mockImplementationOnce(() => fail('validation_failed', { password: '흔한 비밀번호' }))
      .mockResolvedValue()
    const onDone = vi.fn()
    const client = fake({ checkRecovery: async () => ({ username: 'mina', resetsSecondFactor: true }), recover })
    const { result } = renderHook(() => useRecovery({ client, onDone }), { wrapper: StrictMode })
    expect(result.current.step).toBe('checking')
    await waitFor(() => expect(result.current).toMatchObject({ step: 'form', username: 'mina', resetsSecondFactor: true }))
    expect(window.location.hash).toBe('')
    await act(() => result.current.submit('password1234'))
    expect(result.current).toMatchObject({ step: 'form', error: { fields: { password: '흔한 비밀번호' } } })
    await act(() => result.current.submit('a good new password'))
    expect(recover).toHaveBeenLastCalledWith(KEY, 'a good new password')
    expect(onDone).toHaveBeenCalledExactlyOnceWith('mina')
  })

  it('asks for the key when the link was used or the page was opened without one', async () => {
    open(`/recover#${KEY}`)
    const checkRecovery = vi.fn<AuthClient['checkRecovery']>().mockImplementation(() => fail('recovery_key_invalid'))
    const used = renderHook(() => useRecovery({ client: fake({ checkRecovery }), onDone: vi.fn() }))
    await waitFor(() =>
      expect(used.result.current).toMatchObject({ step: 'key', rejectedKey: KEY, error: { kind: 'recovery_key_invalid' } }),
    )
    used.unmount()
    expect(renderHook(() => useRecovery({ client: fake({}), onDone: vi.fn() })).result.current).toMatchObject({ step: 'key', error: null })
  })
})

describe('useAuthRequest', () => {
  it('keeps the error for the page and calls back only after a success', async () => {
    const request = vi
      .fn<(input: string) => Promise<string>>()
      .mockImplementationOnce(() => fail('invalid_credentials'))
      .mockResolvedValue('ok')
    const onDone = vi.fn()
    const { result } = renderHook(() => useAuthRequest(request, onDone))
    await act(() => result.current.submit('a'))
    expect(result.current).toMatchObject({ busy: false, error: { kind: 'invalid_credentials' } })
    expect(onDone).not.toHaveBeenCalled()
    await act(() => result.current.submit('b'))
    expect(result.current.error).toBeNull()
    expect(onDone).toHaveBeenCalledExactlyOnceWith('ok')
  })

  it('does not hide a mistake in the code', async () => {
    const { result } = renderHook(() => useAuthRequest(() => Promise.reject(new TypeError('bug')), vi.fn()))
    await act(async () => void (await expect(result.current.submit()).rejects.toThrow('bug')))
    expect(result.current.busy).toBe(false)
  })
})

describe('useSignIn', () => {
  const asks = (...methods: ('totp' | 'passkey' | 'recovery_code')[]) => ({ status: 'second_factor_required' as const, methods })

  function start(methods: Partial<AuthClient>) {
    const onDone = vi.fn()
    const client = fake({ supportsPasskeys: () => true, ...methods })
    return { ...renderHook(() => useSignIn({ client, onDone })), onDone }
  }

  it('is done after the password when that is all the account needs', async () => {
    const signIn = vi
      .fn<AuthClient['signIn']>()
      .mockImplementationOnce(() => fail('invalid_credentials'))
      .mockResolvedValue(SIGNED_IN)
    const { result, onDone } = start({ signIn })
    await act(() => result.current.submitPassword({ login: 'mina', password: 'x' }))
    expect(result.current).toMatchObject({ step: 'password', error: { kind: 'invalid_credentials' } })
    await act(() => result.current.submitPassword({ login: 'mina', password: 'y' }))
    expect(onDone).toHaveBeenCalledExactlyOnceWith(USER, { recoveryCodesLeft: null })
  })

  it('goes on to the code, and to a recovery code when the phone is gone', async () => {
    const secondStep = vi
      .fn<AuthClient['secondStep']>()
      .mockImplementationOnce(() => fail('second_factor_invalid'))
      .mockResolvedValue({ ...SIGNED_IN, recoveryCodesLeft: 3 })
    const { result, onDone } = start({ signIn: async () => asks('totp', 'recovery_code', 'passkey'), secondStep })
    await act(() => result.current.submitPassword({ login: 'mina', password: 'x' }))
    expect(result.current).toMatchObject({ step: 'second_factor', methods: ['totp', 'recovery_code', 'passkey'], error: null })
    expect(onDone).not.toHaveBeenCalled()
    await act(() => result.current.submitCode('123 456'))
    expect(secondStep).toHaveBeenLastCalledWith({ code: '123 456' })
    expect(result.current).toMatchObject({ step: 'second_factor', error: { kind: 'second_factor_invalid' } })
    // 다른 칸으로 옮기면 앞 칸의 오류를 남기지 않는다.
    act(() => result.current.show('recovery_code'))
    expect(result.current).toMatchObject({ step: 'recovery_code', error: null })
    await act(() => result.current.submitRecoveryCode('7KQ2M-9TX4C-HB6RN'))
    expect(secondStep).toHaveBeenLastCalledWith({ recoveryCode: '7KQ2M-9TX4C-HB6RN' })
    expect(onDone).toHaveBeenCalledExactlyOnceWith(USER, { recoveryCodesLeft: 3 })
  })

  it('shows new recovery codes to somebody who has none left', async () => {
    const codes = ['7KQ2M-9TX4C-HB6RN']
    const newRecoveryCodes = vi.fn(async () => codes)
    const { result, onDone } = start({ signInWithPasskey: async () => ({ ...SIGNED_IN, recoveryCodesLeft: 0 }), newRecoveryCodes })
    await act(() => result.current.signInWithPasskey())
    expect(result.current).toMatchObject({ step: 'recovery_codes', recoveryCodes: codes, busy: false })
    expect(onDone).not.toHaveBeenCalled()
    act(() => result.current.finish())
    expect(onDone).toHaveBeenCalledExactlyOnceWith(USER, { recoveryCodesLeft: null })
  })

  it('lets the person in when the codes could not be made, and does not count codes nobody used', async () => {
    const failing = start({
      signInWithPasskey: async () => ({ ...SIGNED_IN, recoveryCodesLeft: 0 }),
      newRecoveryCodes: () => fail('offline'),
    })
    await act(() => failing.result.current.signInWithPasskey())
    expect(failing.onDone).toHaveBeenCalledExactlyOnceWith(USER, { recoveryCodesLeft: 0 })
    const plenty = start({ signInWithPasskey: async () => ({ ...SIGNED_IN, recoveryCodesLeft: 10 }) })
    await act(() => plenty.result.current.signInWithPasskey())
    expect(plenty.onDone).toHaveBeenCalledExactlyOnceWith(USER, { recoveryCodesLeft: null })
  })

  it('asks for the password again when the second step took too long', async () => {
    const { result } = start({ signIn: async () => asks('totp'), secondStep: () => fail('sign_in_expired') })
    await act(() => result.current.submitPassword({ login: 'mina', password: 'x' }))
    await act(() => result.current.submitCode('123456'))
    expect(result.current).toMatchObject({ step: 'password', methods: [], error: { kind: 'sign_in_expired' } })
  })

  it('leads to the enrolment, and back to the password', async () => {
    const { result, onDone } = start({
      signIn: async () => ({ status: 'second_factor_setup_required', methods: ['totp', 'passkey'] }),
    })
    await act(() => result.current.submitPassword({ login: 'mina', password: 'x' }))
    expect(result.current).toMatchObject({ step: 'enroll', enrollable: ['totp', 'passkey'] })
    expect(onDone).not.toHaveBeenCalled()
    act(() => result.current.startOver())
    expect(result.current).toMatchObject({ step: 'password', error: null })
  })

  it('takes a passkey instead of the password', async () => {
    const signInWithPasskey = vi
      .fn<AuthClient['signInWithPasskey']>()
      .mockImplementationOnce(() => fail('passkey_cancelled'))
      .mockResolvedValue(SIGNED_IN)
    const { result, onDone } = start({ signInWithPasskey })
    await act(() => result.current.signInWithPasskey())
    expect(result.current).toMatchObject({ step: 'password', error: { kind: 'passkey_cancelled' } })
    await act(() => result.current.signInWithPasskey())
    expect(onDone).toHaveBeenCalledExactlyOnceWith(USER, { recoveryCodesLeft: null })
  })

  it('does not offer a passkey where the browser has none, unless nothing else is left', async () => {
    for (const [given, shown] of [
      [asks('totp', 'passkey'), ['totp']],
      [asks('passkey'), ['passkey']],
    ] as const) {
      const { result } = start({ signIn: async () => given, supportsPasskeys: () => false })
      await act(() => result.current.submitPassword({ login: 'mina', password: 'x' }))
      expect(result.current.methods).toEqual(shown)
    }
  })
})

describe('useEnrollment', () => {
  const CODES = ['7KQ2M-9TX4C-HB6RN', '3WYPD-J81VE-5QGZA']
  const SETUP = { secret: 'ABCD', uri: 'otpauth://totp/x', state: 'state-1', expiresAt: '2027-01-01T00:30:00Z' }

  function start(methods: Partial<AuthClient>, given: ('totp' | 'passkey')[] = ['totp', 'passkey']) {
    const onDone = vi.fn()
    const onExpired = vi.fn()
    const client = fake({ supportsPasskeys: () => true, ...methods })
    return { ...renderHook(() => useEnrollment({ methods: given, client, onDone, onExpired })), onDone, onExpired }
  }

  it('shows the recovery codes before it is done', async () => {
    const addTotp = vi
      .fn<AuthClient['addTotp']>()
      .mockImplementationOnce(() => fail('second_factor_invalid'))
      .mockResolvedValue({ ...SIGNED_IN, recoveryCodes: CODES })
    const { result, onDone } = start({ startTotp: async () => SETUP, addTotp })
    expect(result.current).toMatchObject({ step: 'choose', methods: ['totp', 'passkey'], totp: null })
    await act(() => result.current.startTotp())
    expect(result.current).toMatchObject({ step: 'totp', totp: { secret: 'ABCD', uri: 'otpauth://totp/x' } })
    await act(() => result.current.submitCode('000000'))
    expect(result.current).toMatchObject({ step: 'totp', totp: { secret: 'ABCD' }, error: { kind: 'second_factor_invalid' } })
    await act(() => result.current.submitCode('123456'))
    expect(addTotp).toHaveBeenLastCalledWith({ state: 'state-1', code: '123456' })
    expect(result.current).toMatchObject({ step: 'recovery_codes', recoveryCodes: CODES, totp: null })
    expect(onDone).not.toHaveBeenCalled()
    act(() => result.current.finish())
    expect(onDone).toHaveBeenCalledExactlyOnceWith(USER)
  })

  it('is done at once when there are no new codes to show', async () => {
    const addPasskey = vi.fn(async () => ({ ...SIGNED_IN, recoveryCodes: null }))
    const { result, onDone } = start({ addPasskey })
    await act(() => result.current.addPasskey('MacBook'))
    expect(addPasskey).toHaveBeenCalledExactlyOnceWith('MacBook')
    expect(onDone).toHaveBeenCalledExactlyOnceWith(USER)
  })

  it('names a passkey after the device when the page has no name for it', async () => {
    const addPasskey = vi.fn(async () => SIGNED_IN)
    const { result } = start({ addPasskey })
    await act(() => result.current.addPasskey())
    expect(addPasskey).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/./))
  })

  it('starts again with a new key when the old one is too old', async () => {
    const startTotp = vi
      .fn<AuthClient['startTotp']>()
      .mockResolvedValueOnce(SETUP)
      .mockResolvedValue({ ...SETUP, secret: 'EFGH', state: 'state-2' })
    const { result } = start({ startTotp, addTotp: () => fail('setup_expired') })
    await act(() => result.current.startTotp())
    await act(() => result.current.submitCode('123456'))
    expect(result.current).toMatchObject({ step: 'choose', totp: null, error: { kind: 'setup_expired' } })
    await act(() => result.current.startTotp())
    expect(result.current).toMatchObject({ step: 'totp', totp: { secret: 'EFGH' }, error: null })
    act(() => result.current.back())
    expect(result.current).toMatchObject({ step: 'choose', totp: null })
  })

  it('leaves for the sign-in when the sign-in is over', async () => {
    const { result, onExpired } = start({ startTotp: () => fail('unauthenticated') })
    await act(() => result.current.startTotp())
    expect(onExpired).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'unauthenticated' }))
  })

  it('leaves out the passkey where the browser has none', () => {
    expect(start({ supportsPasskeys: () => false }).result.current.methods).toEqual(['totp'])
  })
})

describe('useConfirmation', () => {
  it('asks who it is only when the server wants to know, then finishes what was started', async () => {
    const removeTotp = vi
      .fn<AuthClient['removeTotp']>()
      .mockResolvedValueOnce()
      .mockImplementationOnce(() => fail('confirmation_required'))
      .mockResolvedValue()
    const confirm = vi
      .fn<AuthClient['confirm']>()
      .mockImplementationOnce(() => fail('invalid_credentials'))
      .mockResolvedValue()
    const client = fake({ removeTotp, confirm })
    const onDone = vi.fn()
    const { result } = renderHook(() => {
      const confirmation = useConfirmation({ client })
      return { confirmation, remove: useAuthRequest(confirmation.client.removeTotp, onDone) }
    })
    await act(() => result.current.remove.submit())
    expect(onDone).toHaveBeenCalledOnce()
    expect(result.current.confirmation.asking).toBe(false)

    await act(async () => void result.current.remove.submit())
    expect(result.current).toMatchObject({ confirmation: { asking: true }, remove: { busy: true } })
    await act(() => result.current.confirmation.submit({ password: 'x' }))
    expect(result.current.confirmation).toMatchObject({ asking: true, error: { kind: 'invalid_credentials' } })
    await act(() => result.current.confirmation.submit({ password: 'y', code: '123456' }))
    await waitFor(() => expect(result.current).toMatchObject({ confirmation: { asking: false, error: null }, remove: { busy: false } }))
    expect(removeTotp).toHaveBeenCalledTimes(3)
    expect(onDone).toHaveBeenCalledTimes(2)
  })

  it('takes a passkey, and lets the person change their mind', async () => {
    const removePasskey = vi.fn<AuthClient['removePasskey']>().mockImplementation(() => fail('confirmation_required'))
    const confirmWithPasskey = vi.fn(async () => undefined)
    const client = fake({ removePasskey, confirmWithPasskey, confirm: () => fail('invalid_credentials') })
    const onDone = vi.fn()
    const { result } = renderHook(() => {
      const confirmation = useConfirmation({ client })
      return { confirmation, remove: useAuthRequest(confirmation.client.removePasskey, onDone) }
    })
    await act(async () => void result.current.remove.submit('p1'))
    await act(() => result.current.confirmation.submit({ password: 'x' }))
    expect(result.current.confirmation.error).toMatchObject({ kind: 'invalid_credentials' })
    await act(async () => result.current.confirmation.cancel())
    expect(result.current).toMatchObject({
      confirmation: { asking: false },
      remove: { busy: false, error: { kind: 'confirmation_required' } },
    })
    removePasskey.mockImplementationOnce(() => fail('confirmation_required')).mockResolvedValue()
    await act(async () => void result.current.remove.submit('p1'))
    expect(result.current.confirmation).toMatchObject({ asking: true, error: null })
    await act(() => result.current.confirmation.submitPasskey())
    await waitFor(() => expect(onDone).toHaveBeenCalledOnce())
    expect(removePasskey).toHaveBeenLastCalledWith('p1')
    expect(confirmWithPasskey).toHaveBeenCalledOnce()
  })
})

describe('useSecurity', () => {
  it('keeps what it knows while it asks again', async () => {
    const before: SecurityOverview = {
      required: false,
      enabled: false,
      confirmed: true,
      addable: ['totp'],
      totp: null,
      recoveryCodesLeft: 0,
      passkeys: [],
    }
    const security = vi
      .fn<AuthClient['security']>()
      .mockImplementationOnce(() => fail('offline'))
      .mockResolvedValueOnce(before)
      .mockImplementationOnce(() => fail('unavailable'))
      .mockResolvedValue({ ...before, recoveryCodesLeft: 10 })
    const client = fake({ security })
    const { result } = renderHook(() => useSecurity({ client }))
    expect(result.current).toMatchObject({ overview: null, error: null })
    await waitFor(() => expect(result.current).toMatchObject({ overview: null, error: { kind: 'offline' } }))
    await act(() => result.current.reload())
    expect(result.current).toMatchObject({ overview: before, error: null })
    await act(() => result.current.reload())
    expect(result.current).toMatchObject({ overview: before, error: { kind: 'unavailable' } })
    await act(() => result.current.reload())
    expect(result.current).toMatchObject({ overview: { recoveryCodesLeft: 10 }, error: null })
  })
})
