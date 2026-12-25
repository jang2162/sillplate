// 이 파일은 pino를 불러오지 않는다. CLI와 instrument.ts가 로거 없이 쓴다.

/** 로그에 싣는 오류. 모양은 pino의 기본 직렬화(`type`, `message`, `stack`)를 따르고, 값이 섞일 수 있는 것은 옮기지 않는다. */
export type SafeError = {
  /** 오류 클래스의 이름. */
  type: string
  /** 값이 섞이는 오류에는 없다. `code`와 이름들로 원인을 찾는다. */
  message?: string
  /** SQLSTATE나 시스템 오류 코드. */
  code?: string | number
  errno?: string | number
  syscall?: string | number
  status?: string | number
  statusCode?: string | number
  schema?: string | number
  table?: string | number
  column?: string | number
  constraint?: string | number
  /** 자리 표시(`$1`)가 든 SQL. 문장 안의 글자 값은 가린다. */
  query?: string
  /** `at …` 줄만. 첫 줄은 `message`의 사본이라 뺀다. */
  stack?: string
  cause?: SafeError
  errors?: SafeError[]
}

/** 값이 아니라 이름이나 번호인 속성. 여기 없는 속성(`detail`, `where`, `params` 등)은 싣지 않는다. */
const NAMES = ['code', 'errno', 'syscall', 'status', 'statusCode', 'schema', 'table', 'column', 'constraint'] as const

const MAX_DEPTH = 5
const MAX_ERRORS = 5
const MAX_QUERY = 2_000

type Loose = Error & Record<string, unknown>

/**
 * `message`에 값이 섞이는 오류인가.
 * - SQLSTATE 22(값이 틀림), 23(제약 위반)
 * - 질의를 감싼 오류(Drizzle: `Failed query: … params: …`)
 * - `JSON.parse`의 `SyntaxError`(본문 조각을 담는다)
 */
function messageHasValues(err: Loose): boolean {
  if (err instanceof SyntaxError || typeof err.query === 'string' || err.message.startsWith('Failed query:')) return true
  return typeof err.code === 'string' && /^2[23][0-9A-Z]{3}$/.test(err.code)
}

/** 원인 가운데 값이 섞인 글. 감싼 쪽의 문구가 이것을 그대로 옮겨 적는 일이 흔하다. */
function hiddenTexts(err: unknown, depth = 0): string[] {
  if (!(err instanceof Error) || depth >= MAX_DEPTH) return []
  const e = err as Loose
  const own = messageHasValues(e) ? [e.message, e.detail, e.where] : [e.detail, e.where]
  const inner = [err.cause, ...(err instanceof AggregateError ? err.errors.slice(0, MAX_ERRORS) : [])]
  return [...own.filter((t): t is string => typeof t === 'string' && t !== ''), ...inner.flatMap((c) => hiddenTexts(c, depth + 1))]
}

/** 로그에 남겨도 되는 문구. 값이 섞이는 오류면 `undefined`. */
export function safeMessage(err: Error): string | undefined {
  const e = err as Loose
  if (messageHasValues(e)) return undefined
  // 긴 것부터 지워야 짧은 것이 긴 것의 일부를 먼저 지워 나머지를 남기는 일이 없다.
  return hiddenTexts(err)
    .sort((a, b) => b.length - a.length)
    .reduce((message, hidden) => message.replaceAll(hidden, '…'), err.message)
}

/**
 * 오류를 로그에 남길 모양으로 바꾼다(ADR-0003 「로그에 고객 데이터 본문을 남기지 않는다」). 받은 오류는 고치지 않는다.
 * `createLogger`는 `err`, `error`, `cause` 자리에 이것을 쓴다. 로거를 거치지 않는 출력(CLI의 표준 오류)에는 직접 부른다.
 */
export function safeError(err: unknown): SafeError {
  return convert(err, 0)
}

function convert(err: unknown, depth: number): SafeError {
  // 오류가 아닌 것을 던졌으면 그 값 자체가 데이터일 수 있다.
  if (!(err instanceof Error)) return { type: typeof err }
  const e = err as Loose
  const out: SafeError = { type: typeof err.constructor === 'function' ? err.constructor.name : err.name }
  const message = safeMessage(err)
  if (message !== undefined) out.message = message
  for (const key of NAMES) {
    const value = e[key]
    if (typeof value === 'number' || (typeof value === 'string' && value !== '')) out[key] = value
  }
  if (typeof e.query === 'string') out.query = e.query.replace(/'(?:[^']|'')*'/g, "'…'").slice(0, MAX_QUERY)
  const frames = (err.stack ?? '').split('\n').filter((line) => /^\s+at /.test(line))
  if (frames.length > 0) out.stack = frames.join('\n')
  if (depth + 1 >= MAX_DEPTH) return out
  if (err.cause !== undefined) out.cause = convert(err.cause, depth + 1)
  if (err instanceof AggregateError) out.errors = err.errors.slice(0, MAX_ERRORS).map((inner) => convert(inner, depth + 1))
  return out
}
