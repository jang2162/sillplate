import { pino } from 'pino'
import type { DestinationStream, Logger } from 'pino'

export type LoggerOptions = { level: string; format: 'json' | 'pretty'; name: string }

const REDACT = ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]', '*.password', '*.secret']

/** `destination`을 주면 transport 없이 그 스트림에 쓴다(테스트용). pretty는 워커 스레드를 쓰므로 운영 외에는 피한다. */
export function createLogger(opts: LoggerOptions, destination?: DestinationStream): Logger {
  const base = { name: opts.name, level: opts.level, redact: REDACT }
  if (destination) return pino(base, destination)
  if (opts.format === 'pretty') return pino({ ...base, transport: { target: 'pino-pretty' } })
  return pino(base)
}
