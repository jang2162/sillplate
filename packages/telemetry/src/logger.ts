import { pino } from 'pino'
import type { DestinationStream, Logger, LoggerOptions as PinoOptions } from 'pino'
import { safeError, safeMessage } from './error.ts'

export type LoggerOptions = {
  level: string
  format: 'json' | 'pretty'
  name: string
  /**
   * `err`, `error`, `cause` 자리의 오류를 어떻게 싣는가. 기본 `omit`은 행의 값과 질의의 매개변수를 뺀다(`safeError`).
   * `keep`은 pino의 기본 직렬화다. 오류 객체의 속성이 모두 남는다(PostgreSQL의 `detail` 등).
   */
  errorValues?: 'omit' | 'keep'
}

const REDACT = ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]', '*.password', '*.secret']

const NO_MESSAGE = '(값이 섞일 수 있는 문구를 뺐습니다. err의 code를 보세요)'

const serialize = (value: unknown) => (value instanceof Error ? safeError(value) : value)
const messageOf = (err: Error) => safeMessage(err) ?? NO_MESSAGE

const omitErrorValues: Pick<PinoOptions, 'serializers' | 'hooks'> = {
  serializers: { err: serialize, error: serialize, cause: serialize },
  hooks: {
    // 문구 없이 오류만 남기면 pino가 직렬화를 거치지 않은 `err.message`를 `msg`로 쓴다. 문구에 끼워 넣는 오류(`%s`)도 같다.
    logMethod(args, method) {
      const [first, ...rest] = args as unknown[]
      const err = first instanceof Error ? first : (first as { err?: unknown } | null | undefined)?.err
      const hasMessage = rest[0] !== undefined || (first as { msg?: unknown } | null | undefined)?.msg !== undefined
      const next =
        err instanceof Error && !hasMessage ? [first, messageOf(err)] : [first, ...rest.map((a) => (a instanceof Error ? messageOf(a) : a))]
      method.apply(this, next as Parameters<typeof method>)
    },
  },
}

/** `destination`을 주면 transport 없이 그 스트림에 쓴다(테스트용). pretty는 워커 스레드를 쓰므로 운영 외에는 피한다. */
export function createLogger(opts: LoggerOptions, destination?: DestinationStream): Logger {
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
