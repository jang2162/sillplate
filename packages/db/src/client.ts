import { Kysely, PostgresDialect } from 'kysely'
import pg from 'pg'

export type DbHandle = {
  pool: pg.Pool
  /** 스키마 타입은 서비스가 정한다. core는 타입을 모른다. */
  db: Kysely<unknown>
  close(): Promise<void>
}

export function createDb(cfg: { DATABASE_URL: string; DATABASE_POOL_MAX: number }): DbHandle {
  const pool = new pg.Pool({ connectionString: cfg.DATABASE_URL, max: cfg.DATABASE_POOL_MAX })
  const db = new Kysely<unknown>({ dialect: new PostgresDialect({ pool }) })
  return {
    pool,
    db,
    close: async () => {
      // Kysely는 자기가 쿼리를 한 번도 안 했으면 destroy()에서 풀을 닫지 않는다. 풀만 쓴 경우를 위해 남았으면 닫는다.
      // destroy()가 이미 닫았으면 다시 부르지 않는다(두 번 부르면 오류).
      await db.destroy()
      if (!pool.ended) await pool.end()
    },
  }
}
