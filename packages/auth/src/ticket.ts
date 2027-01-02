import { createHmac, timingSafeEqual } from 'node:crypto'

/**
 * 서버가 서명한 짧은 표. 로그인의 앞 단계를 마쳤다는 것과 패스키의 challenge를 담는다.
 * DB에 줄을 만들지 않는다. 로그인하지 않은 사람이 요청을 쏟아부어도 쌓이는 것이 없고, DB를 읽은 사람이 쓸 것도 없다.
 * 내용은 가리지 않으므로 비밀값을 담지 않는다.
 */
export function tickets(authSecret: string, now: () => number = Date.now) {
  const sign = (purpose: string, body: string) => {
    const key = createHmac('sha256', authSecret).update(`sillplate ticket ${purpose}`).digest()
    return createHmac('sha256', key).update(body).digest()
  }
  /** 다른 용도의 것, 고친 것, 기한이 지난 것은 모두 null이다. */
  const open = (purpose: string, ticket: string | undefined): { data: Record<string, string>; expires: number } | null => {
    const [body, signature, ...rest] = ticket?.split('.') ?? []
    if (!body || !signature || rest.length > 0) return null
    const expected = sign(purpose, body)
    const given = Buffer.from(signature, 'base64url')
    if (given.toString('base64url') !== signature || given.length !== expected.length || !timingSafeEqual(given, expected)) return null
    const ticketBody = JSON.parse(Buffer.from(body, 'base64url').toString())
    return ticketBody.expires > now() ? ticketBody : null
  }
  return {
    sign(purpose: string, data: Record<string, string>, lifetimeMs: number): string {
      const body = Buffer.from(JSON.stringify({ data, expires: now() + lifetimeMs })).toString('base64url')
      return `${body}.${sign(purpose, body).toString('base64url')}`
    },
    open,
    read: (purpose: string, ticket: string | undefined): Record<string, string> | null => open(purpose, ticket)?.data ?? null,
    /** 짧은 값을 저장할 때의 해시. 서버의 비밀 키가 들어가 DB만 읽은 사람은 하나씩 맞혀 볼 수 없다. */
    mac: (purpose: string, text: string): string => sign(purpose, text).toString('base64url'),
  }
}
