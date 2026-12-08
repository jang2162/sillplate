import type pg from 'pg'
import type { MigrationSource } from './migrations/files.ts'
import { getMigrationStatus } from './migrations/status.ts'

// @sillplate/http의 ReadinessCheck와 구조가 같다. db가 http에 의존하지 않도록 로컬로 선언한다(구조적 타이핑으로 호환).
export type ReadinessCheck = { name: string; check(): Promise<void> }

export function dbReadiness(pool: pg.Pool, sources: MigrationSource[]): ReadinessCheck[] {
  return [
    {
      name: 'db',
      check: async () => {
        await pool.query('SELECT 1')
      },
    },
    {
      name: 'migrations',
      check: async () => {
        const { pending } = await getMigrationStatus({ pool, sources })
        if (pending.length > 0) throw new Error(`pending migrations: ${pending.length}`)
      },
    },
  ]
}
