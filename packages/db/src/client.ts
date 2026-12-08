import { Kysely, PostgresDialect } from 'kysely'
import pg from 'pg'

export type DbHandle = {
  pool: pg.Pool
  /** 스키마 타입은 서비스가 정한다. core는 타입을 모른다. */
  db: Kysely<unknown>
  /** 풀을 닫고, 모든 연결의 소켓이 닫힌 뒤에 끝난다. */
  close(): Promise<void>
}

export function createDb(cfg: { DATABASE_URL: string; DATABASE_POOL_MAX: number }): DbHandle {
  const pool = new pg.Pool({ connectionString: cfg.DATABASE_URL, max: cfg.DATABASE_POOL_MAX })
  const db = new Kysely<unknown>({ dialect: new PostgresDialect({ pool }) })
  // pg-pool의 end()는 클라이언트를 목록에서 빼자마자 resolve하고 소켓은 그 뒤에 닫힌다. 닫은 직후 서버가 내려가면
  // 아직 열린 연결이 서버의 종료 오류(57P01)를 받아 처리되지 않은 'error'가 된다. 열린 연결을 세어 다 닫힐 때까지 기다린다.
  const open = new Set<pg.PoolClient>()
  pool.on('connect', (client) => open.add(client))
  // 'remove'는 클라이언트의 소켓이 닫힌('end') 뒤에 온다.
  pool.on('remove', (client) => open.delete(client))
  const allClosed = () =>
    new Promise<void>((resolve) => {
      const check = () => {
        if (open.size > 0) return
        pool.off('remove', check)
        resolve()
      }
      pool.on('remove', check)
      check()
    })
  return {
    pool,
    db,
    close: async () => {
      // Kysely는 자기가 쿼리를 한 번도 안 했으면 destroy()에서 풀을 닫지 않는다. 풀만 쓴 경우를 위해 남았으면 닫는다.
      // destroy()가 이미 닫았으면 다시 부르지 않는다(두 번 부르면 오류).
      await db.destroy()
      if (!pool.ended) await pool.end()
      await allClosed()
    },
  }
}
