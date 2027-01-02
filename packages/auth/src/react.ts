import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { AuthError, createAuthClient, httpsAddress, looksLikeKey } from './client.ts'
import type {
  AppApproval,
  AppApprovalRequest,
  AppSignInRequest,
  AuthClient,
  AuthPageConfig,
  SetupInput,
  SetupProof,
  TotpSetup,
} from './client.ts'
import { createConnectScreen } from './connect-screen.ts'
import type { ConnectState } from './connect-screen.ts'
import type { FactorMethod, SecondFactorMethod, SecurityOverview, SessionUser, SignedIn, SignInResult } from './contract.ts'
import { deviceName } from './webauthn.ts'

/**
 * 첫 설정, 로그인, 2단계 인증, 복구, 계정 보안 화면의 상태. 모양은 앱이 그린다.
 * 화면이 지킬 것(`http`에서 비밀값 칸을 그리지 않기, 키를 주소창에서 지우기)은 여기서 지킨다(docs/guides/setup-contract.md 「화면이 지킬 것」).
 */

export { AuthError, createAuthClient, httpsAddress, looksLikeKey } from './client.ts'
export type {
  AppApproval,
  AppApprovalRequest,
  AppSignInErrorKind,
  AppSignInRequest,
  AuthClient,
  AuthClientOptions,
  AuthErrorKind,
  AuthPageConfig,
  CodeProof,
  ConnectScreenErrorKind,
  SetupInput,
  SetupProof,
  TotpSetup,
} from './client.ts'
export type { ConnectAsked, ConnectConfirmation, ConnectState } from './connect-screen.ts'
export type {
  FactorMethod,
  PublicAuthConfig,
  SecondFactorMethod,
  SecurityOverview,
  SessionUser,
  SignedIn,
  SignInPolicy,
  SignInResult,
} from './contract.ts'

const defaultClient = createAuthClient()

/** 훅 안에서 기다린 것이 실패했을 때. 화면에 보일 수 없는 오류(코드의 잘못)는 그대로 던진다. */
function asAuthError(e: unknown): AuthError {
  if (e instanceof AuthError) return e
  throw e
}

export type AuthConfigState =
  /** `http`로 열려 `https`로 옮기는 동안도 여기다. **이때 비밀값 칸을 그리지 않는다.** */
  { status: 'loading' } | { status: 'failed'; error: AuthError; retry(): void } | { status: 'ready'; config: AuthPageConfig }

/**
 * 화면이 무엇을 그릴지. 비밀값을 받는 화면은 모두 이것이 `ready`인 다음에 그린다.
 * 공개 주소가 `https`인데 화면이 `http`로 열렸으면 `#` 뒤의 키까지 그대로 옮긴다.
 */
export function useAuthConfig(opts: { client?: AuthClient; moveTo?(url: string): void } = {}): AuthConfigState {
  const { client = defaultClient } = opts
  const [state, setState] = useState<AuthConfigState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const moveTo = useLatest(opts.moveTo ?? ((url: string) => window.location.replace(url)))
  useEffect(() => {
    let left = false
    client.config().then(
      (config) => {
        if (left) return
        const url = httpsAddress(config.publicUrl, window.location)
        if (url) moveTo.current(url)
        else setState({ status: 'ready', config })
      },
      (e: unknown) => {
        if (left) return
        const retry = () => {
          setState({ status: 'loading' })
          setAttempt((n) => n + 1)
        }
        setState({ status: 'failed', error: asAuthError(e), retry })
      },
    )
    return () => void (left = true)
  }, [client, attempt, moveTo])
  return state
}

/** 이펙트를 다시 돌리지 않고 마지막 값을 부른다. */
function useLatest<T>(value: T): { readonly current: T } {
  const ref = useRef(value)
  useEffect(() => void (ref.current = value))
  return ref
}

const keyInAddress = (): string => {
  try {
    return decodeURIComponent(window.location.hash.slice(1))
  } catch {
    return ''
  }
}

/**
 * 주소의 `#` 뒤에 있던 키. 읽은 뒤 주소창과 방문 기록에서 지운다.
 * 열려 있는 화면에 새 링크를 붙여 넣으면 `#` 뒤만 달라져 화면이 다시 열리지 않는다. 그때는 `onKey`로 알린다.
 */
function useKeyFromAddress(onKey: (key: string) => void): string {
  // 읽기만 한다. 개발 모드의 React는 처음 값을 두 번 만든다.
  const [first] = useState(keyInAddress)
  const latest = useLatest(onKey)
  useEffect(() => {
    const clear = () => {
      const { pathname, search, hash } = window.location
      if (hash) window.history.replaceState(window.history.state, '', pathname + search)
    }
    const changed = () => {
      const key = keyInAddress()
      clear()
      if (key) latest.current(key)
    }
    clear()
    window.addEventListener('hashchange', changed)
    return () => window.removeEventListener('hashchange', changed)
  }, [latest])
  return first
}

/** 한 번에 하나만 보낸다. 두 번 눌러도 요청은 하나다. */
function useSending() {
  const [busy, setBusy] = useState(false)
  const sending = useRef(false)
  const run = useCallback(async (work: () => Promise<void>) => {
    if (sending.current) return
    sending.current = true
    setBusy(true)
    try {
      await work()
    } finally {
      sending.current = false
      setBusy(false)
    }
  }, [])
  return { busy, run }
}

/** 로그인이나 비밀번호 변경처럼 한 번 보내고 끝나는 것. 실패하면 `error`에 담고, 성공하면 `onDone`을 부른다. */
export function useAuthRequest<Input extends unknown[], Result>(
  request: (...input: Input) => Promise<Result>,
  onDone: (result: Result) => void,
): {
  busy: boolean
  error: AuthError | null
  submit(...input: Input): Promise<void>
  /** 앞의 오류를 지운다. 창을 닫았다가 다시 열 때 쓴다. */
  clear(): void
} {
  const { busy, run } = useSending()
  const [error, setError] = useState<AuthError | null>(null)
  const latest = useLatest({ request, onDone })
  const submit = useCallback(
    (...input: Input) =>
      run(async () => {
        setError(null)
        let result: Result
        try {
          result = await latest.current.request(...input)
        } catch (e) {
          setError(asAuthError(e))
          return
        }
        latest.current.onDone(result)
      }),
    [run, latest],
  )
  return { busy, error, submit, clear: useCallback(() => setError(null), []) }
}

export type SetupStep =
  /** 링크의 키를 확인하는 중. */
  | 'checking'
  /** 설정 키를 입력받는다. */
  | 'key'
  /** 키가 만료됐다. 새 키를 얻는 명령을 보인다. */
  | 'expired'
  /** 조직과 관리자 계정을 입력받는다. */
  | 'form'
  /** 첫 설정은 끝났고, 2단계 인증을 등록해야 로그인된다. `methods`를 `useEnrollment`에 넘긴다. */
  | 'enroll'

export type SetupState = {
  step: SetupStep
  /** `form`에서 옛 관리자 토큰이나 설정 키를 받는 칸도 그린다(`submit`의 `proof`). 옮겨 온 서버에 링크 없이 들어왔을 때다. */
  asksProof: boolean
  /** `enroll`에서 등록할 수 있는 것. */
  methods: FactorMethod[]
  /** 확인하지 못한 키. 입력 칸의 처음 값으로 쓰면 다시 치지 않아도 된다. */
  rejectedKey: string
  busy: boolean
  /** 칸에 붙일 것은 `error.fields`에 있다. 키나 토큰의 오류인지는 `error.kind`로 가른다. */
  error: AuthError | null
  submitKey(text: string): Promise<void>
  submit(input: SetupInput & { proof?: string }): Promise<void>
}

/**
 * 첫 설정. `useAuthConfig`가 `ready`이고 `config.setup?.required`일 때만 그리는 화면에서 부른다.
 * 키는 이 훅의 상태에만 있다. 화면이 입력받은 것은 단계가 바뀌어도 남게 화면의 맨 위에 둔다.
 */
export function useSetup(opts: {
  config: AuthPageConfig
  client?: AuthClient
  /** 로그인까지 됐다. 2단계 인증을 등록해야 하면 부르지 않고 `enroll`로 간다. */
  onDone(user: SessionUser): void
  /** 다른 사람이 먼저 마쳤다. 로그인 화면으로 보낸다. */
  onAlreadyDone(): void
}): SetupState {
  const { config, client = defaultClient } = opts
  const adopted = config.setup?.required === true && config.setup.previousToken
  const latest = useLatest(opts)
  const { busy, run } = useSending()
  const fromAddress = useKeyFromAddress((key) => void submitKey(key))
  const [state, setState] = useState<Pick<SetupState, 'step' | 'methods' | 'rejectedKey' | 'error'> & { key: string | null }>({
    step: fromAddress ? 'checking' : adopted ? 'form' : 'key',
    methods: [],
    key: null,
    rejectedKey: '',
    error: null,
  })

  const failed = useCallback(
    (e: unknown, key: string) => {
      const error = asAuthError(e)
      if (error.kind === 'setup_completed') return latest.current.onAlreadyDone()
      // 옮겨 온 서버는 키 대신 옛 토큰을 넣을 수 있어 막다른 화면을 보이지 않는다.
      const step = adopted ? 'form' : error.kind === 'setup_key_expired' ? 'expired' : 'key'
      setState({ step, methods: [], key: null, rejectedKey: key, error })
    },
    [adopted, latest],
  )

  const check = useCallback(
    async (key: string, left: () => boolean = () => false) => {
      try {
        await client.checkSetup({ key })
        if (!left()) setState({ step: 'form', methods: [], key, rejectedKey: '', error: null })
      } catch (e) {
        if (!left()) failed(e, key)
      }
    },
    [client, failed],
  )

  useEffect(() => {
    if (!fromAddress) return
    let left = false
    void check(fromAddress, () => left)
    return () => void (left = true)
  }, [fromAddress, check])

  const submitKey = useCallback((text: string) => run(() => check(text)), [run, check])

  const submit = useCallback(
    ({ proof: typed = '', ...input }: SetupInput & { proof?: string }) =>
      run(async () => {
        setState((s) => ({ ...s, error: null }))
        const key = state.key ?? (adopted && !looksLikeKey(typed) ? null : typed)
        const proof: SetupProof = key === null ? { previousToken: typed.trim() } : { key }
        let result: SignInResult
        try {
          result = await client.finishSetup(proof, input)
        } catch (e) {
          const error = asAuthError(e)
          const ofProof = ['setup_key_invalid', 'setup_key_expired', 'previous_token_invalid', 'setup_completed'].includes(error.kind)
          if (ofProof) failed(error, key ?? '')
          else setState((s) => ({ ...s, error }))
          return
        }
        if (result.status === 'signed_in') return latest.current.onDone(result.user)
        // 방금 만든 계정이라 이미 켜져 있을 수는 없다.
        const methods = result.status === 'second_factor_setup_required' ? result.methods : []
        setState({ step: 'enroll', methods, key: null, rejectedKey: '', error: null })
      }),
    [run, state.key, adopted, client, failed, latest],
  )

  const { step, methods, key, rejectedKey, error } = state
  return { step, asksProof: step === 'form' && key === null, methods, rejectedKey, busy, error, submitKey, submit }
}

export type RecoveryState = {
  /** `key`는 복구 키를 입력받고, `form`은 새 비밀번호를 입력받는다. */
  step: 'checking' | 'key' | 'form'
  /** `form`에서 누구의 비밀번호인지 보인다. */
  username: string
  /** `form`에서 알린다. 비밀번호를 정하면 인증 앱, 복구 코드, 패스키가 모두 지워진다. */
  resetsSecondFactor: boolean
  rejectedKey: string
  busy: boolean
  error: AuthError | null
  submitKey(text: string): Promise<void>
  submit(password: string): Promise<void>
}

/** 복구 링크. 마쳐도 로그인되지 않는다. `onDone`에서 로그인 화면으로 보낸다. */
export function useRecovery(opts: { client?: AuthClient; onDone(username: string): void }): RecoveryState {
  const { client = defaultClient } = opts
  const latest = useLatest(opts)
  const { busy, run } = useSending()
  const fromAddress = useKeyFromAddress((key) => void submitKey(key))
  const [state, setState] = useState<
    Pick<RecoveryState, 'step' | 'username' | 'resetsSecondFactor' | 'rejectedKey' | 'error'> & { key: string }
  >({
    step: fromAddress ? 'checking' : 'key',
    username: '',
    resetsSecondFactor: false,
    key: '',
    rejectedKey: '',
    error: null,
  })

  const check = useCallback(
    async (key: string, left: () => boolean = () => false) => {
      try {
        const { username, resetsSecondFactor } = await client.checkRecovery(key)
        if (!left()) setState({ step: 'form', username, resetsSecondFactor, key, rejectedKey: '', error: null })
      } catch (e) {
        if (!left()) setState({ step: 'key', username: '', resetsSecondFactor: false, key: '', rejectedKey: key, error: asAuthError(e) })
      }
    },
    [client],
  )

  useEffect(() => {
    if (!fromAddress) return
    let left = false
    void check(fromAddress, () => left)
    return () => void (left = true)
  }, [fromAddress, check])

  const submitKey = useCallback((text: string) => run(() => check(text)), [run, check])

  const submit = useCallback(
    (password: string) =>
      run(async () => {
        setState((s) => ({ ...s, error: null }))
        try {
          await client.recover(state.key, password)
        } catch (e) {
          const error = asAuthError(e)
          if (error.kind === 'recovery_key_invalid') {
            setState({ step: 'key', username: '', resetsSecondFactor: false, key: '', rejectedKey: state.key, error })
          } else {
            setState((s) => ({ ...s, error }))
          }
          return
        }
        latest.current.onDone(state.username)
      }),
    [run, client, state.key, state.username, latest],
  )

  const { step, username, resetsSecondFactor, rejectedKey, error } = state
  return { step, username, resetsSecondFactor, rejectedKey, busy, error, submitKey, submit }
}

/** 이 브라우저에서 쓸 수 없는 패스키는 권하지 않는다. 그것밖에 없으면 남긴다. 누르면 까닭을 알린다. */
function usable<M extends string>(client: AuthClient, methods: readonly M[]): M[] {
  const rest = methods.filter((m) => m !== 'passkey' || client.supportsPasskeys())
  return rest.length > 0 ? rest : [...methods]
}

export type SignInStep =
  /** 사용자 이름과 비밀번호. */
  | 'password'
  /** 켜 둔 2단계 인증. `methods`에 있는 것만 그린다. */
  | 'second_factor'
  /** 복구 코드를 입력받는다. */
  | 'recovery_code'
  /** 2단계 인증을 등록해야 로그인된다. `enrollable`을 `useEnrollment`에 넘긴다. */
  | 'enroll'
  /** 로그인은 됐지만 복구 코드가 하나도 없어 새로 발급했다. `recoveryCodes`를 보이고 `finish`를 부른다. */
  | 'recovery_codes'

export type SignInState = {
  step: SignInStep
  methods: SecondFactorMethod[]
  enrollable: FactorMethod[]
  recoveryCodes: string[]
  busy: boolean
  error: AuthError | null
  submitPassword(input: { login?: string; password: string }): Promise<void>
  submitCode(code: string): Promise<void>
  submitRecoveryCode(code: string): Promise<void>
  /** 누른 처리 안에서 바로 부른다. 늦으면 브라우저가 창을 열지 않는다. */
  signInWithPasskey(): Promise<void>
  /** 코드와 복구 코드의 화면을 오간다. */
  show(step: 'second_factor' | 'recovery_code'): void
  /** 다른 길로 끝난 로그인(`useAppSignIn`의 `onDone`)을 이어받는다. 복구 코드가 하나도 없으면 여기서도 새로 보인다. */
  continueWith(result: SignedIn): Promise<void>
  /** 비밀번호부터 다시. `error`는 그 화면에 보인다. */
  startOver(error?: AuthError): void
  /** 복구 코드를 보관했다. */
  finish(): void
}

/** 로그인. 로그인이 끝났을 때만 `onDone`을 부른다. 복구 코드로 들어왔으면 남은 수를 함께 준다. 하나도 안 남았으면 새로 발급해 먼저 보인다. */
export function useSignIn(opts: {
  client?: AuthClient
  onDone(user: SessionUser, more: { recoveryCodesLeft: number | null }): void
}): SignInState {
  const { client = defaultClient } = opts
  const latest = useLatest(opts)
  const { busy, run } = useSending()
  const [state, setState] = useState<
    Pick<SignInState, 'step' | 'methods' | 'enrollable' | 'recoveryCodes' | 'error'> & { user: SessionUser | null }
  >(AT_PASSWORD)

  const startOver = useCallback((error: AuthError | null = null) => setState({ ...AT_PASSWORD, error }), [])

  const send = useCallback(
    (request: () => Promise<SignInResult>, withRecoveryCode = false) =>
      run(async () => {
        setState((s) => ({ ...s, error: null }))
        let result: SignInResult
        try {
          result = await request()
        } catch (e) {
          const error = asAuthError(e)
          if (error.kind === 'sign_in_expired') startOver(error)
          else setState((s) => ({ ...s, error }))
          return
        }
        if (result.status === 'signed_in') {
          const { user, recoveryCodesLeft: left } = result
          if (left === 0) {
            // 이미 로그인됐다. 코드를 만들지 못해도 막지 않는다. 다음 로그인이나 계정 보안에서 다시 만든다.
            const recoveryCodes = await client.newRecoveryCodes().catch(() => null)
            if (recoveryCodes) return setState({ ...AT_PASSWORD, step: 'recovery_codes', recoveryCodes, user })
          }
          return latest.current.onDone(user, { recoveryCodesLeft: withRecoveryCode || left === 0 ? (left ?? null) : null })
        }
        setState(
          result.status === 'second_factor_required'
            ? { ...AT_PASSWORD, step: 'second_factor', methods: usable(client, result.methods) }
            : { ...AT_PASSWORD, step: 'enroll', enrollable: result.methods },
        )
      }),
    [run, client, latest, startOver],
  )

  const { user, ...shown } = state
  return {
    ...shown,
    busy,
    submitPassword: useCallback((input) => send(() => client.signIn(input)), [send, client]),
    submitCode: useCallback((code) => send(() => client.secondStep({ code })), [send, client]),
    submitRecoveryCode: useCallback((recoveryCode) => send(() => client.secondStep({ recoveryCode }), true), [send, client]),
    signInWithPasskey: useCallback(() => send(() => client.signInWithPasskey()), [send, client]),
    continueWith: useCallback((result) => send(async () => result), [send]),
    show: useCallback((step) => setState((s) => ({ ...s, step, error: null })), []),
    startOver,
    finish: useCallback(() => user && latest.current.onDone(user, { recoveryCodesLeft: null }), [user, latest]),
  }
}

const AT_PASSWORD = { step: 'password' as const, methods: [], enrollable: [], recoveryCodes: [], user: null, error: null }

/** 이 오류가 오면 그 요청으로는 더 할 수 있는 것이 없다. */
const endsAppSignIn = ({ kind }: AuthError) => kind === 'app_sign_in_expired' || kind === 'app_code_exhausted'

/** `seconds`가 바뀔 때마다 처음부터 센다. null이면 세지 않는다. */
function useDeadline(deadline: { seconds: number } | null, onEnd: () => void): void {
  const latest = useLatest(onEnd)
  useEffect(() => {
    if (!deadline) return
    const timer = setTimeout(() => latest.current(), deadline.seconds * 1000)
    return () => clearTimeout(timer)
  }, [deadline, latest])
}

export type AppSignInState = {
  /**
   * `idle`은 로그인 화면을 그대로 그린다. `waiting`은 브라우저에서 확인하기를 기다리고, 숫자를 직접 넣는 칸도 그린다.
   * `expired`는 요청이 끝났다. 까닭은 `error`에 있다. `start`로 다시 시작한다.
   */
  step: 'idle' | 'waiting' | 'expired'
  busy: boolean
  error: AuthError | null
  start(): Promise<void>
  /** 같은 요청으로 브라우저를 다시 연다. */
  reopen(): Promise<void>
  /** 사람이 옮겨 적은 숫자. */
  submitCode(code: string): Promise<void>
  /**
   * 앱으로 돌아온 링크. 지금 기다리는 요청의 것이면 로그인하고 true를 준다.
   * 아니면 **아무것도 보내지 않고** false를 준다. 남이 만든 링크를 눌러도 바뀌는 것이 없고, 틀린 횟수에도 들지 않는다.
   */
  accept(link: { tag: string; code: string }): boolean
  /** 다른 방법으로 로그인한다. 뒤늦게 돌아온 링크는 버려진다. */
  cancel(): void
}

/** 패스키를 쓸 수 없는 앱의 로그인. 브라우저를 열고 돌아오기를 기다린다. 앱의 비밀값은 화면의 기억에만 있다. */
export function useAppSignIn(opts: {
  client?: AuthClient
  /** 기본 브라우저로 그 요청의 화면을 연다. 열지 못했으면 `AuthError`를 던진다. */
  open(request: string): Promise<unknown>
  /** `useSignIn`의 `continueWith`에 넘긴다. */
  onDone(result: SignedIn): void
}): AppSignInState {
  const { client = defaultClient } = opts
  const latest = useLatest(opts)
  const opening = useSending()
  const finishing = useSending()
  /** 지금 기다리는 요청. 그만두거나 끝나면 비운다. 여기 없는 요청의 답과 링크는 버린다. */
  const current = useRef<AppSignInRequest | 'starting' | null>(null)
  const [state, setState] = useState<Pick<AppSignInState, 'step' | 'error'> & { deadline: { seconds: number } | null }>(AT_REST)

  const end = useCallback((step: 'idle' | 'expired', error: AuthError | null) => {
    current.current = null
    setState({ step, error, deadline: null })
  }, [])
  useDeadline(state.deadline, () => end('expired', client.errorFor('app_sign_in_expired')))
  useEffect(() => () => void (current.current = null), [])

  const openBrowser = useCallback(
    async (asked: AppSignInRequest) => {
      try {
        await latest.current.open(asked.request)
      } catch (e) {
        const error = asAuthError(e)
        if (current.current === asked) setState((s) => ({ ...s, error }))
      }
    },
    [latest],
  )

  const start = useCallback(
    () =>
      opening.run(async () => {
        current.current = 'starting'
        setState((s) => ({ ...s, error: null, deadline: null }))
        let asked: AppSignInRequest
        try {
          asked = await client.startAppSignIn()
        } catch (e) {
          const error = asAuthError(e)
          if (current.current === 'starting') end('idle', error)
          return
        }
        if (current.current !== 'starting') return // 그사이 그만뒀다.
        current.current = asked
        setState({ step: 'waiting', error: null, deadline: { seconds: asked.expiresIn } })
        await openBrowser(asked)
      }),
    [opening.run, client, end, openBrowser],
  )

  const reopen = useCallback(
    () =>
      opening.run(async () => {
        const asked = current.current
        if (!asked || asked === 'starting') return
        setState((s) => ({ ...s, error: null }))
        await openBrowser(asked)
      }),
    [opening.run, openBrowser],
  )

  const submitCode = useCallback(
    (code: string) =>
      finishing.run(async () => {
        const asked = current.current
        if (!asked || asked === 'starting') return
        setState((s) => ({ ...s, error: null }))
        let result: SignedIn
        try {
          result = await asked.finish(code)
        } catch (e) {
          const error = asAuthError(e)
          if (current.current !== asked) return
          if (endsAppSignIn(error)) end('expired', error)
          else setState((s) => ({ ...s, error }))
          return
        }
        // 기다리는 사이 그만뒀어도 이미 로그인됐다.
        end('idle', null)
        latest.current.onDone(result)
      }),
    [finishing.run, end, latest],
  )

  const accept = useCallback(
    ({ tag, code }: { tag: string; code: string }) => {
      const asked = current.current
      if (!asked || asked === 'starting' || asked.tag !== tag) return false
      void submitCode(code)
      return true
    },
    [submitCode],
  )

  const { step, error } = state
  return {
    step,
    error,
    busy: opening.busy || finishing.busy,
    start,
    reopen,
    submitCode,
    accept,
    cancel: useCallback(() => end('idle', null), [end]),
  }
}

const AT_REST = { step: 'idle' as const, error: null, deadline: null }

export type AppApprovalState = {
  /**
   * `ask`는 「패스키로 확인」 버튼을 그린다. **이미 로그인된 브라우저여도 저절로 승인하지 않는다.**
   * `approved`는 누구로 로그인되는지와 앱으로 돌아가는 버튼을, `expired`는 앱에서 다시 시작하라는 글을 그린다.
   */
  step: 'checking' | 'ask' | 'approved' | 'expired'
  /** `approved`에서만. `tag`와 `code`를 앱으로 돌아가는 링크에 싣는다. */
  approval: AppApproval | null
  busy: boolean
  error: AuthError | null
  /** 누른 처리 안에서 바로 부른다. `approved`에서 부르면 앞 숫자를 버리고 다른 계정으로 다시 확인한다. */
  approve(): Promise<void>
}

/** 앱이 연 브라우저의 화면(`/sign-in/app#<요청>`). 이 브라우저는 로그인시키지 않는다. */
export function useAppApproval(opts: { client?: AuthClient } = {}): AppApprovalState {
  const { client = defaultClient } = opts
  const { busy, run } = useSending()
  const fromAddress = useKeyFromAddress((request) => setRequest(request))
  const [request, setRequest] = useState(fromAddress)
  /** 화면을 열 때 받아 둔 것. 한 번 쓰면 비우고 다음에는 새로 받는다. */
  const opened = useRef<AppApprovalRequest | null>(null)
  const [state, setState] = useState<Omit<AppApprovalState, 'busy' | 'approve'> & { deadline: { seconds: number } | null }>({
    step: 'checking',
    approval: null,
    error: null,
    deadline: null,
  })

  const failed = useCallback((e: unknown) => {
    const error = asAuthError(e)
    opened.current = null
    if (endsAppSignIn(error)) setState({ step: 'expired', approval: null, error, deadline: null })
    else setState((s) => ({ ...s, step: 'ask', approval: null, error }))
  }, [])
  useDeadline(state.deadline, () => failed(client.errorFor('app_sign_in_expired')))

  useEffect(() => {
    if (!request) return
    let left = false
    opened.current = null
    setState({ step: 'checking', approval: null, error: null, deadline: null })
    client.openAppSignIn(request).then(
      (asked) => {
        if (left) return
        opened.current = asked
        setState({ step: 'ask', approval: null, error: null, deadline: { seconds: asked.expiresIn } })
      },
      (e: unknown) => {
        if (!left) failed(e)
      },
    )
    return () => void (left = true)
  }, [client, request, failed])

  const approve = useCallback(
    () =>
      run(async () => {
        setState((s) => ({ ...s, step: 'ask', approval: null, error: null }))
        try {
          const asked = opened.current ?? (await client.openAppSignIn(request))
          opened.current = null
          const approval = await asked.approve()
          setState({ step: 'approved', approval, error: null, deadline: { seconds: approval.expiresIn } })
        } catch (e) {
          failed(e)
        }
      }),
    [run, client, request, failed],
  )

  if (!request) return { step: 'expired', approval: null, error: client.errorFor('app_sign_in_expired'), busy: false, approve }
  const { step, approval, error } = state
  return { step, approval, error, busy, approve }
}

/**
 * CLI나 앱의 연결을 승인하는 화면(`/connect#<요청>`). `useAuthConfig`가 `ready`인 다음에 그린다.
 * `Details`는 서비스의 `connect.review`가 답하는 모양이다.
 */
export function useConnect<Details = unknown>(opts: { client?: AuthClient } = {}): ConnectState<Details> {
  const fromAddress = useKeyFromAddress((request) => screen.open(request))
  const [screen] = useState(() => createConnectScreen(opts.client ?? defaultClient, fromAddress))
  useEffect(() => screen.start(), [screen])
  // 바깥의 상태로 잇는다. 이 길의 변경은 그 자리에서 그려지므로, 화면을 떠나기 전에 지운 숫자가 정말 사라진다.
  return useSyncExternalStore(screen.subscribe, screen.state, screen.state) as ConnectState<Details>
}

export type EnrollmentStep =
  /** `methods` 가운데 고른다. */
  | 'choose'
  /** 인증 앱에 `totp`를 넣고 코드로 확인한다. */
  | 'totp'
  /** 복구 코드를 보인다. 지금만 볼 수 있다. */
  | 'recovery_codes'

export type EnrollmentState = {
  step: EnrollmentStep
  methods: FactorMethod[]
  /** `uri`를 QR 코드로 그리고, `secret`은 직접 입력할 수 있게 글자로 보인다. */
  totp: Pick<TotpSetup, 'secret' | 'uri'> | null
  recoveryCodes: string[]
  busy: boolean
  error: AuthError | null
  startTotp(): Promise<void>
  submitCode(code: string): Promise<void>
  /** 누른 처리 안에서 바로 부른다. 이름을 주지 않으면 기기의 종류로 짓는다. */
  addPasskey(name?: string): Promise<void>
  back(): void
  /** 복구 코드를 보관했다. */
  finish(): void
}

/**
 * 2단계 인증이나 패스키의 등록. 로그인과 첫 설정의 `enroll`, 첫 설정 뒤의 패스키 권유, 계정 보안에서 함께 쓴다.
 * 복구 코드가 나오면 `finish`까지 `onDone`을 미룬다. 이미 로그인된 것이라 화면을 닫아도 로그인은 남지만 코드는 다시 볼 수 없다.
 */
export function useEnrollment(opts: {
  methods: readonly FactorMethod[]
  /** 계정 보안에서는 `useConfirmation`의 것을 준다. */
  client?: AuthClient
  onDone(user: SessionUser): void
  /** 등록하는 동안 로그인이 끝났다. 로그인 화면으로 보낸다(`useSignIn`의 `startOver`). */
  onExpired(error: AuthError): void
}): EnrollmentState {
  const { client = defaultClient } = opts
  const latest = useLatest(opts)
  const { busy, run } = useSending()
  const [state, setState] = useState<{ step: EnrollmentStep; totp: TotpSetup | null; done: SignedIn | null; error: AuthError | null }>(
    AT_CHOICE,
  )

  const send = useCallback(
    (work: () => Promise<void>) =>
      run(async () => {
        setState((s) => ({ ...s, error: null }))
        try {
          await work()
        } catch (e) {
          const error = asAuthError(e)
          if (error.kind === 'unauthenticated') latest.current.onExpired(error)
          else if (error.kind === 'setup_expired') setState({ ...AT_CHOICE, error })
          else setState((s) => ({ ...s, error }))
        }
      }),
    [run, latest],
  )

  const added = useCallback(
    (result: SignedIn) => {
      if (result.recoveryCodes?.length) setState({ step: 'recovery_codes', totp: null, done: result, error: null })
      else latest.current.onDone(result.user)
    },
    [latest],
  )

  const { step, totp, done, error } = state
  return {
    step,
    methods: usable(client, opts.methods),
    totp,
    recoveryCodes: done?.recoveryCodes ?? [],
    busy,
    error,
    startTotp: useCallback(
      () =>
        send(async () => {
          const setup = await client.startTotp()
          setState({ step: 'totp', totp: setup, done: null, error: null })
        }),
      [send, client],
    ),
    submitCode: useCallback(
      (code) => send(async () => added(await client.addTotp({ state: totp?.state ?? '', code }))),
      [send, added, client, totp],
    ),
    addPasskey: useCallback((name = deviceName()) => send(async () => added(await client.addPasskey(name))), [send, added, client]),
    back: useCallback(() => setState(AT_CHOICE), []),
    finish: useCallback(() => done && latest.current.onDone(done.user), [done, latest]),
  }
}

const AT_CHOICE = { step: 'choose' as const, totp: null, done: null, error: null }

type ConfirmationProof = Parameters<AuthClient['confirm']>[0]

export type ConfirmationState = {
  /** 바꾸는 요청을 이것으로 보낸다. 본인 확인이 필요하면 `asking`이 되고, 확인하면 하던 요청을 마저 한다. */
  client: AuthClient
  /** 본인 확인 창을 그린다. */
  asking: boolean
  busy: boolean
  error: AuthError | null
  /** 2단계 인증이 켜진 계정이면 코드나 복구 코드도 함께 보낸다. */
  submit(proof: ConfirmationProof): Promise<void>
  submitPasskey(): Promise<void>
  /** 그만둔다. 하던 요청은 `confirmation_required`로 실패한다. */
  cancel(): void
}

/** 계정 보안을 바꿀 때의 본인 확인. 로그인한 지 10분이 안 됐으면 묻지 않는다. */
export function useConfirmation(opts: { client?: AuthClient } = {}): ConfirmationState {
  const { client = defaultClient } = opts
  const waiting = useRef<{ proceed(): void; giveUp(): void } | null>(null)
  const [asking, setAsking] = useState(false)
  const end = useCallback((how: 'proceed' | 'giveUp') => {
    const current = waiting.current
    waiting.current = null
    setAsking(false)
    current?.[how]()
  }, [])
  useEffect(() => () => waiting.current?.giveUp(), [])

  const guarded = useMemo<AuthClient>(() => {
    const ask = (required: AuthError) =>
      new Promise<void>((resolve, reject) => {
        waiting.current?.giveUp()
        waiting.current = { proceed: resolve, giveUp: () => reject(required) }
        setAsking(true)
      })
    const guard =
      <A extends unknown[], R>(method: (...args: A) => Promise<R>) =>
      async (...args: A): Promise<R> => {
        try {
          return await method(...args)
        } catch (e) {
          if (!(e instanceof AuthError) || e.kind !== 'confirmation_required') throw e
          await ask(e)
          return method(...args)
        }
      }
    return {
      ...client,
      supportsPasskeys: () => client.supportsPasskeys(),
      startTotp: guard(() => client.startTotp()),
      addTotp: guard((input) => client.addTotp(input)),
      removeTotp: guard(() => client.removeTotp()),
      addPasskey: guard((name) => client.addPasskey(name)),
      removePasskey: guard((id) => client.removePasskey(id)),
      newRecoveryCodes: guard(() => client.newRecoveryCodes()),
    }
  }, [client])

  const { busy, error, submit, clear } = useAuthRequest(
    (proof: ConfirmationProof | 'passkey') => (proof === 'passkey' ? client.confirmWithPasskey() : client.confirm(proof)),
    () => end('proceed'),
  )
  const cancel = () => {
    clear()
    end('giveUp')
  }
  return { client: guarded, asking, busy, error, submit, submitPasskey: () => submit('passkey'), cancel }
}

/** 로그인한 사람의 보안 설정. 무엇을 바꾼 뒤에는 `reload`를 부른다. */
export function useSecurity(opts: { client?: AuthClient } = {}): {
  /** 처음 불러오는 동안은 null. 다시 불러오는 동안과 실패했을 때는 앞의 것이 남는다. */
  overview: SecurityOverview | null
  error: AuthError | null
  reload(): Promise<void>
} {
  const { client = defaultClient } = opts
  const [state, setState] = useState<{ overview: SecurityOverview | null; error: AuthError | null }>({ overview: null, error: null })
  const load = useCallback(
    async (left: () => boolean = () => false) => {
      try {
        const overview = await client.security()
        if (!left()) setState({ overview, error: null })
      } catch (e) {
        const error = asAuthError(e)
        if (!left()) setState((s) => ({ ...s, error }))
      }
    },
    [client],
  )
  useEffect(() => {
    let left = false
    void load(() => left)
    return () => void (left = true)
  }, [load])
  return { ...state, reload: useCallback(() => load(), [load]) }
}
