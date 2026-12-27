import { pino } from 'pino'
import type { DestinationStream, Logger, LoggerOptions as PinoOptions } from 'pino'
import { safeError, safeMessage } from './error.ts'

export type LoggerOptions = {
  level: string
  format: 'json' | 'pretty'
  name: string
  /**
   * 로그에 실린 오류를 어떻게 남기는가. 기본 `omit`은 행의 값과 질의의 매개변수를 뺀다(`safeError`). 이름과 상관없이
   * 보통 객체와 배열 안의 오류까지 찾는다. 오류를 `{ message, stack }`으로 먼저 풀어 넘기면 오류인지 알 수 없어 빼지 못한다.
   * `keep`은 pino의 기본 직렬화다. 오류 객체의 속성이 모두 남는다(PostgreSQL의 `detail` 등).
   */
  errorValues?: 'omit' | 'keep'
}

const REDACT = ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]', '*.password', '*.secret']

const NO_MESSAGE = '(값이 섞일 수 있는 문구를 뺐습니다. err의 code를 보세요)'

const messageOf = (err: Error) => safeMessage(err) ?? NO_MESSAGE

/** 오류를 찾아 들어가는 깊이. 로그 객체의 바로 아래가 1이다. 순환하는 객체에서도 끝나게 한다. */
const MAX_DEPTH = 5

/** 내용을 들여다봐도 되는 객체. 클래스의 인스턴스(요청, 소켓, 스트림)는 크고 getter가 일을 할 수 있어 보지 않는다. */
function isPlain(value: object): boolean {
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === null || Object.getPrototypeOf(proto) === null
}

/**
 * 값 안의 오류를 `safeError`로 바꾼다. 보통 객체와 배열만 따라 들어간다. 오류가 없으면 받은 값을 그대로 돌려주고, 있으면 복사본을 준다.
 * 바꾸지 않은 오류를 `JSON.stringify`가 만나면 열거되는 속성(PostgreSQL의 `detail` 등)이 모두 나간다.
 */
function hideErrorValues(value: unknown, depth = 1): unknown {
  if (typeof value !== 'object' || value === null) return value
  if (value instanceof Error) return safeError(value)
  if (depth >= MAX_DEPTH) return value
  if (Array.isArray(value)) {
    let copy: unknown[] | undefined
    for (let i = 0; i < value.length; i++) {
      const hidden = hideErrorValues(value[i], depth + 1)
      if (hidden !== value[i]) (copy ??= [...value])[i] = hidden
    }
    return copy ?? value
  }
  return isPlain(value) ? hideFields(value as Fields, depth + 1) : value
}

type Fields = Record<string, unknown>

/** `serializers`에 있는 이름은 건너뛴다. 하위 로거가 자기 직렬화를 달았으면 받은 오류를 그대로 줘야 한다. */
function hideFields<T extends Fields>(fields: T, depth: number, serializers: Fields = {}): T {
  let copy: Fields | undefined
  for (const key of Object.keys(fields)) {
    if (Object.hasOwn(serializers, key)) continue
    const value = fields[key]
    const hidden = hideErrorValues(value, depth)
    if (hidden !== value) (copy ??= { ...fields })[key] = hidden
  }
  return (copy ?? fields) as T
}

const serializersOf = (logger: object) => (logger as { [pino.symbols.serializersSym]?: Fields })[pino.symbols.serializersSym]

const serialize = (value: unknown) => hideErrorValues(value)

const omitErrorValues: Pick<PinoOptions, 'serializers' | 'hooks'> = {
  serializers: { err: serialize, error: serialize, cause: serialize },
  hooks: {
    logMethod(args, method) {
      const [first, ...rest] = args as unknown[]
      const fields =
        typeof first === 'object' && first !== null && !(first instanceof Error) && isPlain(first) ? (first as Fields) : undefined
      const err = first instanceof Error ? first : (first as { err?: unknown } | null | undefined)?.err
      const hasMessage = rest[0] !== undefined || (first as { msg?: unknown } | null | undefined)?.msg !== undefined
      const next = [
        fields ? hideFields(fields, 1, serializersOf(this)) : first,
        // 문구 없이 오류만 남기면 pino가 직렬화를 거치지 않은 `err.message`를 `msg`로 쓴다. 문구에 끼워 넣는 오류(`%s`, `%o`)도 같다.
        ...(err instanceof Error && !hasMessage
          ? [messageOf(err)]
          : rest.map((a) => (a instanceof Error ? messageOf(a) : hideErrorValues(a)))),
      ]
      method.apply(this, next as Parameters<typeof method>)
    },
  },
}

/** 하위 로거에 묶는 값(`child({ … })`)은 위의 훅을 지나지 않는다. 하위 로거는 이 로거를 물려받으므로 한 번만 감싼다. */
function hideInBindings(logger: Logger): Logger {
  const { child, setBindings } = logger
  logger.child = function (this: Logger, bindings: Fields, options?: { serializers?: Fields }) {
    const hidden = bindings && hideFields(bindings, 1, { ...serializersOf(this), ...options?.serializers })
    return child.call(this, hidden, options as never)
  } as Logger['child']
  logger.setBindings = function (this: Logger, bindings: Fields) {
    setBindings.call(this, hideFields(bindings, 1, serializersOf(this)))
  }
  return logger
}

/** `destination`을 주면 transport 없이 그 스트림에 쓴다(테스트용). pretty는 워커 스레드를 쓰므로 운영 외에는 피한다. */
export function createLogger(opts: LoggerOptions, destination?: DestinationStream): Logger {
  const logger = build(opts, destination)
  return opts.errorValues === 'keep' ? logger : hideInBindings(logger)
}

function build(opts: LoggerOptions, destination?: DestinationStream): Logger {
  const base: PinoOptions = {
    name: opts.name,
    level: opts.level,
    redact: REDACT,
    ...(opts.errorValues === 'keep' ? {} : omitErrorValues),
  }
  if (destination) return pino(base, destination)
  if (opts.format === 'pretty') return pino({ ...base, transport: { target: 'pino-pretty' } })
  return pino(base)
}
