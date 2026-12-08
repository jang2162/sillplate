type Queryable = { query(sql: string): Promise<unknown> }

/** 스키마 `core`와 기록 테이블 `core.schema_migrations`를 멱등하게 만든다(ADR-0008 「마이그레이션 파일과 메이저 규칙」). 실행기와 `ensureDbMode`가 함께 쓴다. */
export async function ensureRecordTable(q: Queryable): Promise<void> {
  await q.query('CREATE SCHEMA IF NOT EXISTS core')
  await q.query(`CREATE TABLE IF NOT EXISTS core.schema_migrations (
    package text NOT NULL,
    major int NOT NULL,
    version int NOT NULL,
    name text NOT NULL,
    checksum text NOT NULL,
    applied_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (package, major, version)
  )`)
}
