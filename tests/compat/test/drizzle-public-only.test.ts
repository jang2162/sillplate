import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { coreDbSource, runMigrations } from '@sillplate/db'
import { createTestDatabase, startPostgres } from '@sillplate/testing'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const run = promisify(execFile)
const cwd = fileURLToPath(new URL('..', import.meta.url))

let server: Awaited<ReturnType<typeof startPostgres>>

beforeAll(async () => {
  server = await startPostgres()
}, 180_000)

afterAll(async () => {
  await server?.stop()
})

/** drizzle-kit은 서브프로세스로 돌린다. 실패해도 출력을 보려고 reject를 삼킨다. */
async function drizzleKit(url: string, args: string[], env: Record<string, string> = {}) {
  try {
    const { stdout, stderr } = await run('pnpm', ['exec', 'drizzle-kit', ...args], {
      cwd,
      env: { ...process.env, COMPAT_DATABASE_URL: url, NO_COLOR: '1', ...env },
    })
    return { code: 0, output: stdout + stderr }
  } catch (e) {
    const err = e as { code?: number; stdout?: string; stderr?: string }
    return { code: err.code ?? 1, output: (err.stdout ?? '') + (err.stderr ?? '') }
  }
}

async function migratedDb() {
  const url = await createTestDatabase(server.url)
  const pool = new pg.Pool({ connectionString: url, max: 5 })
  await runMigrations({ pool, sources: [coreDbSource] })
  return { url, pool }
}

describe('drizzle-kit keeps core untouched', () => {
  it('push with schemaFilter [public] creates public.document and preserves core', async () => {
    const { url, pool } = await migratedDb()
    try {
      const result = await drizzleKit(url, ['push', '--force', '--verbose', '--config', 'drizzle/drizzle.config.ts'])
      expect(result.code, result.output).toBe(0)
      // 필터가 있으면 출력에 core 객체가 아예 나오지 않는다(지우려는 문장 포함).
      expect(result.output).not.toMatch(/core|schema_migrations|db_mode/)

      const tables = await pool.query(
        "SELECT table_schema, table_name FROM information_schema.tables WHERE table_schema IN ('public','core') ORDER BY 1, 2",
      )
      const names = tables.rows.map((r) => `${r.table_schema}.${r.table_name}`)
      expect(names).toContain('public.document')
      expect(names).toContain('core.schema_migrations')
      expect(names).toContain('core.db_mode')
      const fn = await pool.query(
        "SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'core' AND p.proname = 'enable_tenant_rls'",
      )
      expect(fn.rowCount).toBe(1)
    } finally {
      await pool.end()
    }
  }, 180_000)

  it('observes what an unfiltered config would do to core (dry run only)', async () => {
    const { url, pool } = await migratedDb()
    try {
      const result = await drizzleKit(
        url,
        [
          'push',
          '--explain',
          '--config',
          'drizzle/drizzle.config.ts',
          // 필터가 없으면 core 테이블이 document의 이름 변경 후보로 잡혀 대화형 선택을 묻는다. 비대화형이라 "새로 만듦"으로 답해 준다.
          '--hints',
          JSON.stringify([{ type: 'create', kind: 'table', entity: ['public', 'document'] }]),
        ],
        {
          COMPAT_UNFILTERED: '1',
        },
      )
      console.log(`--- unfiltered drizzle-kit push --explain (exit ${result.code}) ---\n${result.output}`)
      // 필터가 필수인 근거: 필터 없이는 core 객체를 지우려 든다.
      expect(result.output).toMatch(/Confirm data loss\s+—\s+schema\s+core/)
      expect(result.output).toContain('core.schema_migrations')
      // dry run이므로 core는 그대로여야 한다.
      const left = await pool.query("SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'core'")
      expect(left.rows[0].n).toBeGreaterThanOrEqual(2)
    } finally {
      await pool.end()
    }
  }, 180_000)
})
