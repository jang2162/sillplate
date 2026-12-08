import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { coreDbSource, runMigrations } from '@sillplate/db'
import { createTestDatabase, createTestPool, startPostgres } from '@sillplate/testing'
import { betterAuth } from 'better-auth'
import { PostgresDialect } from 'kysely'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

let server: Awaited<ReturnType<typeof startPostgres>>

beforeAll(async () => {
  server = await startPostgres()
}, 180_000)

afterAll(async () => {
  await server?.stop()
})

describe('better-auth core schema', () => {
  it('runs on the core schema and leaves public empty', async () => {
    const url = await createTestDatabase(server.url)
    const pool = createTestPool({ connectionString: url, max: 5 })
    const authPool = createTestPool({ connectionString: url, max: 5 })
    try {
      await runMigrations({ pool, sources: [coreDbSource] })
      // `auth generate`가 낸 DDL(core 스키마 대상) 그대로. 자세한 생성 방법은 fixtures/auth-gen.config.ts 참고.
      await pool.query(await readFile(fileURLToPath(new URL('../fixtures/better-auth.core.sql', import.meta.url)), 'utf8'))

      const auth = betterAuth({
        baseURL: 'http://localhost:3000',
        secret: 'compat-test-secret-compat-test-secret',
        database: { dialect: new PostgresDialect({ pool: authPool }), type: 'postgres', schemaName: 'core' },
        emailAndPassword: { enabled: true },
      })

      await auth.api.signUpEmail({ body: { name: 'Ada', email: 'ada@example.com', password: 'correct-horse-battery' } })
      const users = await pool.query('SELECT email FROM core."user"')
      expect(users.rows).toEqual([{ email: 'ada@example.com' }])

      const publicTables = await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'")
      expect(publicTables.rows).toEqual([])

      await auth.api.signInEmail({ body: { email: 'ada@example.com', password: 'correct-horse-battery' } })
      const sessions = await pool.query('SELECT count(*)::int AS n FROM core.session')
      // 가입(signUpEmail)과 로그인 각각 세션을 만들 수 있으므로 최소 1행.
      expect(sessions.rows[0].n).toBeGreaterThanOrEqual(1)
    } finally {
      await authPool.end()
      await pool.end()
    }
  }, 120_000)
})
