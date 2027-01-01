import { useCallback, useEffect, useRef, useState } from 'react'
import { AuthError, createAuthClient, httpsAddress, looksLikeKey } from './client.ts'
import type { AuthClient, AuthPageConfig, SetupInput, SetupProof } from './client.ts'
import type { SessionUser } from './contract.ts'

/**
 * 첫 설정, 로그인, 복구 화면의 상태. 모양은 앱이 그린다.
 * 화면이 지킬 것(`http`에서 비밀값 칸을 그리지 않기, 키를 주소창에서 지우기)은 여기서 지킨다(docs/guides/setup-contract.md 「화면이 지킬 것」).
 */

export { AuthError, createAuthClient, httpsAddress, looksLikeKey } from './client.ts'
export type { AuthClient, AuthClientOptions, AuthErrorKind, AuthPageConfig, SetupInput, SetupProof } from './client.ts'
export type { PublicAuthConfig, SessionUser, SignInPolicy } from './contract.ts'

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
export function useAuthRequest<Input, Result>(
  request: (input: Input) => Promise<Result>,
  onDone: (result: Result) => void,
): { busy: boolean; error: AuthError | null; submit(input: Input): Promise<void> } {
  const { busy, run } = useSending()
  const [error, setError] = useState<AuthError | null>(null)
  const latest = useLatest({ request, onDone })
  const submit = useCallback(
    (input: Input) =>
      run(async () => {
        setError(null)
        let result: Result
        try {
          result = await latest.current.request(input)
        } catch (e) {
          setError(asAuthError(e))
          return
        }
        latest.current.onDone(result)
      }),
    [run, latest],
  )
  return { busy, error, submit }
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

export type SetupState = {
  step: SetupStep
  /** `form`에서 옛 관리자 토큰이나 설정 키를 받는 칸도 그린다(`submit`의 `proof`). 옮겨 온 서버에 링크 없이 들어왔을 때다. */
  asksProof: boolean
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
  onDone(user: SessionUser): void
  /** 다른 사람이 먼저 마쳤다. 로그인 화면으로 보낸다. */
  onAlreadyDone(): void
}): SetupState {
  const { config, client = defaultClient } = opts
  const adopted = config.setup?.required === true && config.setup.previousToken
  const latest = useLatest(opts)
  const { busy, run } = useSending()
  const fromAddress = useKeyFromAddress((key) => void submitKey(key))
  const [state, setState] = useState<{ step: SetupStep; key: string | null; rejectedKey: string; error: AuthError | null }>({
    step: fromAddress ? 'checking' : adopted ? 'form' : 'key',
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
      setState({ step, key: null, rejectedKey: key, error })
    },
    [adopted, latest],
  )

  const check = useCallback(
    async (key: string, left: () => boolean = () => false) => {
      try {
        await client.checkSetup({ key })
        if (!left()) setState({ step: 'form', key, rejectedKey: '', error: null })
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
        let user: SessionUser
        try {
          user = await client.finishSetup(proof, input)
        } catch (e) {
          const error = asAuthError(e)
          const ofProof = ['setup_key_invalid', 'setup_key_expired', 'previous_token_invalid', 'setup_completed'].includes(error.kind)
          if (ofProof) failed(error, key ?? '')
          else setState((s) => ({ ...s, error }))
          return
        }
        latest.current.onDone(user)
      }),
    [run, state.key, adopted, client, failed, latest],
  )

  const { step, key, rejectedKey, error } = state
  return { step, asksProof: step === 'form' && key === null, rejectedKey, busy, error, submitKey, submit }
}

export type RecoveryState = {
  /** `key`는 복구 키를 입력받고, `form`은 새 비밀번호를 입력받는다. */
  step: 'checking' | 'key' | 'form'
  /** `form`에서 누구의 비밀번호인지 보인다. */
  username: string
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
  const [state, setState] = useState<Pick<RecoveryState, 'step' | 'username' | 'rejectedKey' | 'error'> & { key: string }>({
    step: fromAddress ? 'checking' : 'key',
    username: '',
    key: '',
    rejectedKey: '',
    error: null,
  })

  const check = useCallback(
    async (key: string, left: () => boolean = () => false) => {
      try {
        const { username } = await client.checkRecovery(key)
        if (!left()) setState({ step: 'form', username, key, rejectedKey: '', error: null })
      } catch (e) {
        if (!left()) setState({ step: 'key', username: '', key: '', rejectedKey: key, error: asAuthError(e) })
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
            setState({ step: 'key', username: '', key: '', rejectedKey: state.key, error })
          } else {
            setState((s) => ({ ...s, error }))
          }
          return
        }
        latest.current.onDone(state.username)
      }),
    [run, client, state.key, state.username, latest],
  )

  const { step, username, rejectedKey, error } = state
  return { step, username, rejectedKey, busy, error, submitKey, submit }
}
