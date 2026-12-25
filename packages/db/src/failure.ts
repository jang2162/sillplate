/**
 * DB에 닿지 못한 오류의 종류.
 * - `unavailable`: 연결을 얻지 못했다. 아무것도 보내지 않았으므로 다시 보내도 된다.
 * - `interrupted`: 보낸 뒤 연결이 끊겼거나 답을 못 받았다. **반영됐는지 모른다.** 쓰기를 그냥 다시 보내면 두 번 들어갈 수 있다.
 */
export type DatabaseFailure = 'unavailable' | 'interrupted'

/** 연결을 맺는 중에만 나는 시스템 오류. 주소를 못 찾은 것과 유닉스 소켓이 없는 것(`ENOENT`)은 `syscall`까지 본다. */
const CONNECT_CODES = new Set(['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'EHOSTDOWN'])
const CONNECT_SYSCALLS = new Set(['connect', 'getaddrinfo'])
const SOCKET_CODES = new Set(['ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'ECONNABORTED'])

/** 서버가 접속을 받지 않았다: 시작·종료 중, 연결 수 초과, 접속 거절. */
const REFUSED_SQLSTATES = new Set(['57P03', '53300', '08001', '08004'])

// pg와 pg-pool의 연결 오류는 코드가 없는 Error라 문구로만 알아볼 수 있다. 문구가 바뀌면 failure.test.ts가 실제 상황에서 잡는다.
const NO_CONNECTION = /^(timeout exceeded when trying to connect|timeout expired|Connection terminated due to connection timeout)$/
const CONNECTION_LOST =
  /^(Connection terminated\b|Query read timeout$|Client (has encountered a connection error|was closed) and is not queryable)/

function classify(err: Error & { code?: unknown; syscall?: unknown }): DatabaseFailure | null {
  if (NO_CONNECTION.test(err.message)) return 'unavailable'
  if (CONNECTION_LOST.test(err.message)) return 'interrupted'
  const { code, syscall } = err
  if (typeof code !== 'string') return null
  if (CONNECT_CODES.has(code) || (typeof syscall === 'string' && CONNECT_SYSCALLS.has(syscall))) return 'unavailable'
  if (REFUSED_SQLSTATES.has(code)) return 'unavailable'
  // 08은 연결 예외, 57P는 운영자 개입(종료, 재시작)이다.
  if (SOCKET_CODES.has(code) || /^(08|57P)[0-9A-Z]{2,3}$/.test(code)) return 'interrupted'
  return null
}

/**
 * DB에 닿지 못한 오류면 그 종류, 아니면(제약 위반, `statement_timeout`의 취소 등 서버가 답한 오류) `null`.
 * 도구가 감싼 오류(Drizzle)도 `cause`를 따라가며 본다. `registerCore`·`mountCore`의 `mapError`에서 503으로 옮기는 데 쓴다.
 *
 * 연결 오류는 다른 서버(S3 등)에 닿지 못했을 때와 모양이 같다. DB 말고도 부르는 코드라면 그 오류를 먼저 가른다. `fetch`의 실패는 여기서 뺀다.
 */
export function databaseFailure(err: unknown): DatabaseFailure | null {
  let current = err
  // 원인이 서로를 가리키는 오류에서 끝나지 않는 일이 없게 깊이를 정한다.
  for (let depth = 0; depth < 8 && current instanceof Error; depth++) {
    if (current instanceof TypeError && current.message === 'fetch failed') return null
    const found = classify(current)
    if (found) return found
    current = current.cause
  }
  return null
}
