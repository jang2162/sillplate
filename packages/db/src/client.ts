import { Kysely, PostgresDialect } from 'kysely'
import pg from 'pg'

/** `DB`는 Kysely의 테이블 타입이다. 서비스가 정하고 core는 확인하지 않는다. */
export type DbHandle<DB = unknown> = {
  pool: pg.Pool
  db: Kysely<DB>
  /** 풀을 닫고, 모든 연결의 소켓이 닫힌 뒤에 끝난다. 서버가 응답하지 않으면 `CLOSE_TIMEOUT_MS` 뒤에 남은 소켓을 끊고 끝난다. */
  close(): Promise<void>
}

export type DbOptions = {
  /**
   * 풀의 연결이 서버 쪽에서 끊겼을 때(DB 재시작, `pg_terminate_backend`, 네트워크 끊김) 그 오류를 받는다. 쉬고 있던 연결과
   * 빌려 간 연결(트랜잭션, `pool.connect()`) 모두 해당하고, 연결 하나에 많아야 한 번 부른다(`pool.query()` 실행 중에 끊기면
   * 오류가 호출자에게만 가고 여기는 부르지 않는다). 끊긴 연결은 풀이 버리고(빌려 간 것은
   * 돌려받을 때) 다음 쿼리는 새로 연결하므로, 할 일은 기록뿐이다. 실행 중이던 쿼리의 실패는 이것과 별개로 호출자에게 간다.
   * pg-pool이 붙이는 `client` 속성은 떼고 넘긴다. 기본은 `console.error`에 오류 코드와 메시지를 한 줄로 쓴다.
   */
  onError?: (err: Error) => void
  /** 새 연결을 맺거나 풀에서 연결을 얻기까지 기다리는 상한(ms). 없으면 끝없이 기다린다. */
  connectionTimeoutMs?: number
  /**
   * 질의 하나의 상한(ms). 없으면 제한하지 않는다. 넘으면 서버가 질의를 취소하고(`57014`) 연결은 계속 쓴다.
   * 서버가 응답하지 않으면 1초 더 기다린 뒤 `Query read timeout`으로 실패하고 그 연결을 버린다(Kysely 트랜잭션에서는 이어지는
   * ROLLBACK의 `Connection terminated unexpectedly`가 대신 온다).
   * 이 풀은 `runMigrations`에 쓸 수 없다. 서버 쪽 제한은 접속할 때 `statement_timeout`으로 보내므로,
   * 이 시작 매개변수를 거부하는 커넥션 풀러(PgBouncer의 기본 설정 등)에서는 풀러가 받도록 설정해야 한다.
   */
  queryTimeoutMs?: number
}

/** 서버가 스스로 취소할 시간을 주고 나서 클라이언트가 포기한다. 먼저 포기하면 멀쩡한 연결까지 버린다. */
const HANG_GRACE_MS = 1_000

const limitedPools = new WeakSet<pg.Pool>()

/** 질의 시간을 제한한 풀인가. `runMigrations`가 거부하는 데 쓴다. */
export function hasQueryLimit(pool: pg.Pool): boolean {
  return limitedPools.has(pool)
}

/**
 * `/ready`만 쓰는 작은 풀. 요청의 풀이 가득 차 있어도 답하고, 서버가 멈춰도 `/ready`의 상한(2초) 안에 실패한다.
 * 질의는 클라이언트가 끊는다. 서버 쪽 제한(`statement_timeout`)은 접속할 때 보내는 값이라, 받지 않는 커넥션 풀러 뒤에서는
 * `/ready`가 늘 503이 된다. 끊긴 연결은 요청의 풀이 알리므로 여기서는 알리지 않는다. 앱을 닫을 때 `close()`를 함께 부른다.
 */
export function createProbeDb<DB = unknown>(cfg: { DATABASE_URL: string }): DbHandle<DB> {
  return open(
    { connectionString: cfg.DATABASE_URL, max: 2, connectionTimeoutMillis: 1_000, query_timeout: 1_500 },
    { limited: true, onError: () => undefined },
  )
}

export function createDb<DB = unknown>(cfg: { DATABASE_URL: string; DATABASE_POOL_MAX: number }, opts: DbOptions = {}): DbHandle<DB> {
  const { connectionTimeoutMs, queryTimeoutMs } = opts
  const config: pg.PoolConfig = {
    connectionString: cfg.DATABASE_URL,
    max: cfg.DATABASE_POOL_MAX,
    ...(connectionTimeoutMs === undefined ? {} : { connectionTimeoutMillis: connectionTimeoutMs }),
    ...(queryTimeoutMs === undefined ? {} : { statement_timeout: queryTimeoutMs, query_timeout: queryTimeoutMs + HANG_GRACE_MS }),
  }
  return open(config, { limited: queryTimeoutMs !== undefined, onError: opts.onError ?? reportConnectionError })
}

function open<DB>(config: pg.PoolConfig, opts: { limited: boolean; onError: (err: Error) => void }): DbHandle<DB> {
  const pool = new pg.Pool(config)
  if (opts.limited) {
    limitedPools.add(pool)
    dropHungConnections(pool)
  }
  forwardConnectionErrors(pool, opts.onError)
  const db = new Kysely<DB>({ dialect: new PostgresDialect({ pool }) })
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

/**
 * 클라이언트 쪽 제한(`query_timeout`)에 걸린 연결을 끊는다. pg는 호출자에게 오류만 주고 연결은 그대로 둔다.
 * 그대로 두면 Kysely 트랜잭션의 ROLLBACK이 앞 질의 뒤에 줄을 섰다가 보내지지 않은 채 제한에 걸리고, 트랜잭션이 열린
 * (`SET LOCAL ROLE`과 `app.org_id`가 남은) 연결이 풀로 돌아간다.
 */
function dropHungConnections(pool: pg.Pool): void {
  pool.on('connect', (client) => {
    const drop = (err: unknown) => {
      if (err instanceof Error && err.message === 'Query read timeout') client.connection.stream.destroy()
    }
    const query = client.query.bind(client) as (...args: unknown[]) => unknown
    client.query = ((...args: unknown[]) => {
      const callback = args.at(-1)
      if (typeof callback === 'function') {
        args[args.length - 1] = (err: unknown, res: unknown) => {
          drop(err)
          callback(err, res)
        }
        return query(...args)
      }
      const result = query(...args)
      if (result instanceof Promise) result.catch(drop)
      return result
    }) as typeof client.query
  })
}

function reportConnectionError(err: Error & { code?: string }): void {
  console.error(`db pool: connection lost (${err.code ?? 'no code'}): ${err.message}`)
}

/**
 * 연결이 끊긴 오류를 쉬는 동안과 빌려 간 동안 모두 받아 `report`로 넘긴다. 리스너가 없으면 EventEmitter가 던져 프로세스가 죽는다.
 *
 * pg-pool은 쉬는 클라이언트의 'error'만 풀의 'error'로 다시 내고, 빌려 줄 때 그 리스너를 뗀다(`pool.query()`만 자기 리스너를 단다).
 * Kysely 트랜잭션처럼 `pool.connect()`로 빌려 간 동안의 'error'는 받을 곳이 없으므로 'acquire'~'release' 동안 직접 단다.
 * 끊긴 클라이언트는 쿼리 오류 뒤 'end'에서 한 번 더 'error'를 내고, 그것이 돌려받은 뒤라 풀의 'error'로 올 수도 있어서
 * 클라이언트마다 많아야 한 번 넘긴다. 돌려받을 때 `_queryable`이 거짓이면 pg-pool이 그 클라이언트를 버린다.
 * 오류에 pg-pool이 붙이는 `client`는 뗀다. 빌려 간 동안의 오류는 쿼리 호출자와 같은 객체일 수 있어 pg-pool이 붙인 것만 뗀다.
 * 떼는 이유: 비밀번호는 비열거 속성이지만 소유 속성을 모두 도는 직렬화기는 그것까지 쓴다.
 */
function forwardConnectionErrors(pool: pg.Pool, report: (err: Error) => void): void {
  const reported = new WeakSet<pg.PoolClient>()
  const forward = (err: Error, client: pg.PoolClient) => {
    if (reported.has(client)) return
    reported.add(client)
    const tagged = err as { client?: unknown }
    if (tagged.client === client) delete tagged.client
    report(err)
  }
  pool.on('error', forward)
  const checkedOut = new WeakMap<pg.PoolClient, (err: Error) => void>()
  pool.on('acquire', (client) => {
    const listener = (err: Error) => forward(err, client)
    checkedOut.set(client, listener)
    client.on('error', listener)
  })
  pool.on('release', (_err, client) => {
    const listener = checkedOut.get(client)
    if (!listener) return
    client.off('error', listener)
    checkedOut.delete(client)
  })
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
