import { Kysely, PostgresDialect } from 'kysely'
import pg from 'pg'

export type DbHandle = {
  pool: pg.Pool
  /** 스키마 타입은 서비스가 정한다. core는 타입을 모른다. */
  db: Kysely<unknown>
  /** 풀을 닫고, 모든 연결의 소켓이 닫힌 뒤에 끝난다. 서버가 응답하지 않으면 `CLOSE_TIMEOUT_MS` 뒤에 남은 소켓을 끊고 끝난다. */
  close(): Promise<void>
}

export type DbOptions = {
  /**
   * 풀에서 쉬고 있던 연결이 서버 쪽에서 끊겼을 때(DB 재시작, `pg_terminate_backend`, 네트워크 끊김) 그 오류를 받는다.
   * 풀은 이 오류를 알리기 전에 끊긴 연결을 이미 버렸고 다음 쿼리는 새로 연결하므로, 할 일은 기록뿐이다.
   * 기본은 `console.error`에 오류 코드와 메시지를 한 줄로 쓴다.
   */
  onError?: (err: Error) => void
}

export function createDb(cfg: { DATABASE_URL: string; DATABASE_POOL_MAX: number }, opts: DbOptions = {}): DbHandle {
  const pool = new pg.Pool({ connectionString: cfg.DATABASE_URL, max: cfg.DATABASE_POOL_MAX })
  // 풀은 유휴 연결의 오류를 자기 'error' 이벤트로 다시 낸다. 리스너가 없으면 EventEmitter가 던져 프로세스가 죽는다.
  pool.on('error', opts.onError ?? reportIdleError)
  const db = new Kysely<unknown>({ dialect: new PostgresDialect({ pool }) })
  const closeConnections = trackConnections(pool)
  return {
    pool,
    db,
    close: async () => {
      // Kysely는 자기가 쿼리를 한 번도 안 했으면 destroy()에서 풀을 닫지 않는다. 풀만 쓴 경우를 위해 남았으면 닫는다.
      // destroy()가 이미 닫았으면 다시 부르지 않는다(두 번 부르면 오류).
      await db.destroy()
      if (!pool.ended) await pool.end()
      await closeConnections()
    },
  }
}

/** pg-pool이 오류에 붙이는 `client`(연결 설정 전체)는 로그를 부풀리기만 하므로 코드와 메시지만 쓴다. */
function reportIdleError(err: Error & { code?: string }): void {
  console.error(`db pool: idle connection lost (${err.code ?? 'no code'}): ${err.message}`)
}

/**
 * 풀을 닫은 뒤 소켓이 닫히기를 기다리는 상한. 서버가 살아 있으면 몇 ms 안에 닫히므로 이 값은 서버가 응답하지 않을 때만 쓰인다.
 * reference-app은 SIGTERM에 `app.close()` → `close()` → 텔레메트리 정리를 차례로 하고, compose의 `stop_grace_period`가 10s다.
 * 그 안에서 앞뒤 단계 몫을 남기려고 짧게 고정한다. 설정으로 열지 않는 것은 정상 경로에서는 쓰이지 않는 값이라서다.
 */
const CLOSE_TIMEOUT_MS = 2_000

/**
 * 풀의 연결을 세고, 돌려준 함수가 그 연결이 모두 닫힐 때까지 기다리게 한다. 풀을 닫은(`end()`) 뒤에 부른다.
 *
 * pg-pool의 `end()`는 클라이언트를 목록에서 빼자마자 resolve하고 소켓은 그 뒤에 닫힌다. 닫은 직후 서버가 내려가면 아직 열린
 * 연결이 서버의 종료 오류(57P01)를 받아 처리되지 않은 'error'가 된다. 그래서 소켓이 닫힐 때까지 기다린다.
 * 단 pg는 Terminate를 보내고 half-close만 하므로, 서버가 멈췄거나 네트워크가 끊겨 FIN이 안 오면 TCP 타임아웃까지 닫히지 않는다.
 * 상한을 넘으면 남은 소켓을 직접 끊는다(그 뒤로는 서버가 보내는 것을 받을 소켓이 없다).
 */
function trackConnections(pool: pg.Pool): () => Promise<void> {
  const open = new Set<pg.PoolClient>()
  pool.on('connect', (client) => open.add(client))
  // 'remove'는 클라이언트의 소켓이 닫힌('end') 뒤에 온다.
  pool.on('remove', (client) => open.delete(client))
  return () =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        for (const client of open) client.connection.stream.destroy()
      }, CLOSE_TIMEOUT_MS)
      const check = () => {
        if (open.size > 0) return
        clearTimeout(timer)
        pool.off('remove', check)
        resolve()
      }
      pool.on('remove', check)
      check()
    })
}
