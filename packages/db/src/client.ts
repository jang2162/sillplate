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
  // db.destroy()가 풀을 종료하므로 pool.end()를 따로 부르지 않는다(두 번 부르면 오류).
  return { pool, db, close: () => db.destroy() }
}
