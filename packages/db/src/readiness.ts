import type pg from 'pg'
import type { MigrationSource } from './migrations/files.ts'
import type { ServiceMigrator } from './migrations/runner.ts'
import { getMigrationStatus } from './migrations/status.ts'

// @sillplate/http의 ReadinessCheck와 구조가 같다. db가 http에 의존하지 않도록 로컬로 선언한다(구조적 타이핑으로 호환).
export type ReadinessCheck = { name: string; check(): Promise<void> }

/**
 * `/ready`의 검사 둘(`db`, `migrations`). `pool`에는 `createProbeDb`의 풀을 준다. 요청의 풀을 주면 그 풀이 가득 찼을 때 준비되지 않은 것으로 답한다.
 * `service`를 주면 `migrations`가 서비스의 남은 마이그레이션까지 본다. `/ready`는 몇 초마다 불리므로 `pending`은 가벼워야 한다.
 */
export function dbReadiness(
  pool: pg.Pool,
  sources: MigrationSource[],
  opts: { service?: Pick<ServiceMigrator, 'pending'> } = {},
): ReadinessCheck[] {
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
        const count = pending.length + ((await opts.service?.pending({ pool })) ?? 0)
        if (count > 0) throw new Error(`pending migrations: ${count}`)
      },
    },
  ]
}
