import { Writable } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { createLogger } from '../src/index.ts'

function sink() {
  const lines: string[] = []
  const stream = new Writable({
    write(chunk, _enc, cb) {
      lines.push(String(chunk))
      cb()
    },
  })
  return { lines, stream }
}

describe('createLogger', () => {
  it('redacts authorization header', () => {
    const { lines, stream } = sink()
    const log = createLogger({ level: 'info', format: 'json', name: 'test' }, stream)
    log.info(
      {
        req: { headers: { authorization: 'Bearer tok-SECRET-123', cookie: 'sid=COOKIE-VAL', accept: 'x' } },
        res: { headers: { 'set-cookie': 'sid=SETCOOKIE-VAL' } },
        user: { password: 'PW-VAL', secret: 'SECRET-VAL' },
      },
      'request',
    )
    const out = lines.join('')
    for (const raw of ['tok-SECRET-123', 'COOKIE-VAL', 'SETCOOKIE-VAL', 'PW-VAL', 'SECRET-VAL']) {
      expect(out).not.toContain(raw)
    }
    expect(out).toContain('"accept":"x"')
    expect(JSON.parse(lines[0]!).name).toBe('test')
  })
})
