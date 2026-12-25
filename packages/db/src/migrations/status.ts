import type pg from 'pg'
import { MigrationPendingError } from '../errors.ts'
import type { MigrationSource } from './files.ts'
import { planMigrations, readRecords } from './runner.ts'
import type { ServiceMigrator } from './runner.ts'

export type Entry = { package: string; version: number; name: string }
export type MigrationStatus = {
  applied: Entry[]
  pending: Entry[]
  /** 적용됐지만 이 코드에 없는 core 마이그레이션. 비어 있지 않으면 더 새로운 버전이 DB를 올린 뒤다. 앱은 떠도 되지만 `migrate`는 거부한다. */
  ahead: Entry[]
  /** `service`를 넘기지 않으면 null. */
  servicePending: number | null
}

type StatusOptions = { pool: pg.Pool; sources: MigrationSource[]; service?: ServiceMigrator }

/** 읽기 전용이다. 잠금을 잡지 않고 기록 테이블이 없어도 동작한다. */
export async function getMigrationStatus(opts: StatusOptions): Promise<MigrationStatus> {
  const { pool, sources, service } = opts
  const toEntry = (r: { package: string; version: number; name: string }): Entry => ({
    package: r.package,
    version: r.version,
    name: r.name,
  })
  const applied = (await readRecords(pool)).map(toEntry)
  const planned = await planMigrations(pool, sources, 'allow')
  const pending = planned.flatMap(({ source, steps }) =>
    steps.map(({ file }) => ({ package: source.name, version: file.version, name: file.name })),
  )
  const ahead = planned.flatMap((p) => p.ahead.map(toEntry))
  const servicePending = service ? await service.pending({ pool }) : null
  return { applied, pending, ahead, servicePending }
}

/**
 * 미적용 마이그레이션이 있으면 `MigrationPendingError`. 앱을 시작하기 전에 부른다.
 * DB가 이 코드보다 앞서 있으면(배포 중의 앞 버전, 되돌린 앱) 통과한다.
 */
export async function assertMigrationsApplied(opts: StatusOptions & { command: string }): Promise<void> {
  const status = await getMigrationStatus(opts)
  const count = status.pending.length + (status.servicePending ?? 0)
  if (count > 0) {
    throw new MigrationPendingError(`미적용 마이그레이션 ${count}건이 있어 시작하지 않습니다. 먼저 실행하세요: ${opts.command}`)
  }
}
