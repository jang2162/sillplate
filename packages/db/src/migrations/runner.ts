import type pg from 'pg'
import { hasQueryLimit } from '../client.ts'
import { MigrationError } from '../errors.ts'
import { ensureDbMode } from '../mode.ts'
import type { DbMode } from '../mode.ts'
import { readMigrationFiles } from './files.ts'
import type { MigrationFile, MigrationSource } from './files.ts'
import { ensureRecordTable } from './record-table.ts'

/** 바꾸지 않는다(ADR-0008 「마이그레이션 파일과 메이저 규칙」). 같은 DB에서 실행기가 동시에 돌지 않게 한다. */
export const MIGRATION_LOCK_KEY = 7020251208

export type ServiceMigrator = {
  name: string
  migrate(ctx: { pool: pg.Pool }): Promise<void>
  /** 아직 적용하지 않은 서비스 마이그레이션 수. 필수다. 빠지면 0건으로 세어져 적용하지 않은 채 앱이 뜬다. */
  pending(ctx: { pool: pg.Pool }): Promise<number>
}

export type MigrationRecord = { package: string; major: number; version: number; name: string; checksum: string }

export type PlannedStep = { file: MigrationFile; baselineOnly: boolean }
export type PlannedSource = {
  source: MigrationSource
  steps: PlannedStep[]
  /** DB에는 적용됐지만 이 코드에는 없는 기록. 더 새로운 버전이 적용했다. */
  ahead: MigrationRecord[]
}

/**
 * 더 새로운 버전이 적용한 기록을 만났을 때. 실행기는 `reject`, 읽기만 하는 쪽(앱 시작, `/ready`, `migrate status`)은 `allow`다.
 * 새 스키마에서 바로 앞 버전의 코드가 돌아야 하기 때문이다(ADR-0005 「무중단을 위한 두 단계 변경」).
 */
export type AheadPolicy = 'reject' | 'allow'

type Queryable = { query: pg.Pool['query'] }

export async function readRecords(q: Queryable): Promise<MigrationRecord[]> {
  const exists = await q.query("SELECT to_regclass('core.schema_migrations') IS NOT NULL AS ok")
  if (!exists.rows[0].ok) return []
  const res = await q.query<MigrationRecord>(
    'SELECT package, major, version, name, checksum FROM core.schema_migrations ORDER BY package, major, version',
  )
  return res.rows
}

/** 무엇을 실행할지 정한다. 규칙을 어기면 `MigrationError`. DB는 읽기만 한다. */
export async function planMigrations(q: Queryable, sources: MigrationSource[], ahead: AheadPolicy): Promise<PlannedSource[]> {
  const records = await readRecords(q)
  const planned: PlannedSource[] = []
  for (const source of sources) {
    const files = await readMigrationFiles(source)
    planned.push({
      source,
      ...planSource(
        source,
        files,
        records.filter((r) => r.package === source.name),
        ahead,
      ),
    })
  }
  return planned
}

function planSource(
  source: MigrationSource,
  files: MigrationFile[],
  records: MigrationRecord[],
  aheadPolicy: AheadPolicy,
): Omit<PlannedSource, 'source'> {
  const all = files.map((file) => ({ file, baselineOnly: false }))
  if (records.length === 0) return { steps: all, ahead: [] }

  const current = Math.max(...records.map((r) => r.major))
  const { name, major } = source

  // 바로 다음 메이저까지만 받는다. 메이저는 건너뛸 수 없고 다음 메이저는 이 메이저의 마지막 상태를 이어받으므로 남은 파일이 없다.
  if (major === current - 1 && aheadPolicy === 'allow') {
    return { steps: [], ahead: records.filter((r) => r.major === current) }
  }
  if (major < current) {
    throw new MigrationError(
      `${name}: DB는 메이저 ${current}.x인데 이 코드의 마이그레이션은 ${major}.x입니다. 더 새로운 버전의 코드로 실행하세요.`,
    )
  }
  if (major > current + 1) {
    throw new MigrationError(
      `${name}: 메이저 버전을 건너뛸 수 없습니다(${current}.x → ${major}.x). 먼저 ${current + 1}.x 마지막 버전으로 올리세요.`,
    )
  }

  if (major === current) {
    const byVersion = new Map(records.filter((r) => r.major === major).map((r) => [r.version, r]))
    const known = new Set(files.map((f) => f.version))
    const ahead = [...byVersion.values()].filter((r) => !known.has(r.version))
    if (ahead[0] && aheadPolicy === 'reject') {
      throw new MigrationError(
        `적용된 마이그레이션 파일이 없습니다: ${name} ${ahead[0].name}. 더 새로운 버전이 적용한 DB라면 그 버전 이상의 코드로 실행하세요.`,
      )
    }
    const steps = all.filter(({ file }) => {
      const rec = byVersion.get(file.version)
      if (!rec) return true
      if (rec.checksum !== file.checksum || rec.name !== file.name) {
        throw new MigrationError(`이미 적용된 마이그레이션이 바뀌었습니다: ${name} ${file.name}`)
      }
      return false
    })
    return { steps, ahead }
  }

  // major === current + 1: 이전 메이저의 마지막까지 올라온 DB만 이어받을 수 있다.
  const { requires } = source
  if (!requires) {
    throw new MigrationError(`${name}: 메이저 ${major}.x로 올리려면 requires(이전 메이저의 최소 버전)가 필요합니다.`)
  }
  if (requires.major !== current) {
    throw new MigrationError(`${name}: requires.major(${requires.major})가 DB의 메이저(${current})와 다릅니다.`)
  }
  const reached = Math.max(...records.filter((r) => r.major === current).map((r) => r.version))
  if (reached < requires.version) {
    throw new MigrationError(
      `${name}: 메이저 ${major}.x는 ${current}.x의 ${requires.version}번 이상이 적용된 DB에서만 시작합니다(현재 ${reached}번). 먼저 ${current}.x 마지막 버전으로 올리세요.`,
    )
  }
  const baseline = source.baseline ?? 0
  if (baseline > files.length) {
    throw new MigrationError(`${name}: baseline(${baseline})이 파일 수(${files.length})보다 큽니다.`)
  }
  return { steps: files.map((file) => ({ file, baselineOnly: file.version <= baseline })), ahead: [] }
}

const INSERT_RECORD = 'INSERT INTO core.schema_migrations (package, major, version, name, checksum) VALUES ($1, $2, $3, $4, $5)'

function recordParams(source: MigrationSource, file: MigrationFile) {
  return [source.name, source.major, file.version, file.name, file.checksum]
}

async function inTransaction(client: pg.PoolClient, fn: () => Promise<void>): Promise<void> {
  await client.query('BEGIN')
  try {
    await fn()
    await client.query('COMMIT')
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw e
  }
}

async function applyStep(client: pg.PoolClient, source: MigrationSource, file: MigrationFile): Promise<void> {
  try {
    if (file.transactional) {
      await inTransaction(client, async () => {
        await client.query(file.sql)
        await client.query(INSERT_RECORD, recordParams(source, file))
      })
    } else {
      // CREATE INDEX CONCURRENTLY 등은 트랜잭션 안에서 못 돈다. 문장 하나로 쓴다.
      await client.query(file.sql)
      await client.query(INSERT_RECORD, recordParams(source, file))
    }
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e)
    throw new MigrationError(`마이그레이션 실패: ${source.name} ${file.name}: ${reason}`, { cause: e })
  }
}

/** roles 모드면 core 파일을 app_owner로 실행해 core 객체의 소유자를 app_owner로 맞춘다(ADR-0008 「DB 모드」). */
async function asOwner(client: pg.PoolClient, mode: DbMode, fn: () => Promise<void>): Promise<void> {
  if (mode !== 'roles') return fn()
  // 세션 단위 SET ROLE은 파일 트랜잭션이 ROLLBACK돼도 남으므로 실패해도 되돌린다.
  await client.query('SET ROLE app_owner')
  try {
    await fn()
  } catch (e) {
    // 원래 오류를 가리지 않는다. 되돌리기에 실패하면 withLock이 연결을 버린다.
    await client.query('RESET ROLE').catch(() => undefined)
    throw e
  }
  await client.query('RESET ROLE')
}

async function withLock<T>(pool: pg.Pool, log: (line: string) => void, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect()
  let broken: Error | undefined
  try {
    const got = await client.query('SELECT pg_try_advisory_lock($1) AS ok', [MIGRATION_LOCK_KEY])
    if (!got.rows[0].ok) {
      // 다른 실행기가 끝나기를 기다리는 동안 멈춘 것처럼 보이지 않게 알린다.
      log('마이그레이션 잠금을 기다리는 중…')
      await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY])
    }
    return await fn(client)
  } finally {
    try {
      // 실패 경로에서 역할이 바뀐 채 풀에 돌아가지 않게 한 번 더 되돌린다.
      await client.query('RESET ROLE')
      await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY])
    } catch (e) {
      // 잠금을 못 풀었으면 연결을 닫아 세션 잠금이 사라지게 한다.
      broken = e instanceof Error ? e : new Error(String(e))
    }
    client.release(broken)
  }
}

export async function runMigrations(opts: {
  pool: pg.Pool
  sources: MigrationSource[]
  service?: ServiceMigrator
  log?: (line: string) => void
}): Promise<{ applied: string[] }> {
  const { pool, sources, service, log = () => undefined } = opts
  const applied: string[] = []

  if (hasQueryLimit(pool)) {
    // 오래 걸리는 문장이 중간에 끊긴다. 트랜잭션 밖에서 도는 파일은 반쯤 만든 인덱스를 남길 수 있다.
    throw new MigrationError(
      'queryTimeoutMs를 준 풀로는 마이그레이션을 실행할 수 없습니다. 제한 없는 createDb(config)를 따로 만들어 쓰세요.',
    )
  }
  // pg.Pool은 max가 없으면 10을 쓴다. 서비스 훅이 잠금 연결 말고 하나 더 필요하다.
  if (service && (pool.options.max ?? 10) < 2) {
    throw new MigrationError('서비스 마이그레이션을 함께 실행하려면 DATABASE_POOL_MAX가 2 이상이어야 합니다.')
  }

  // 잠금 연결 하나로 core 전체와 서비스 훅을 감싼다. 서비스 훅은 pool의 다른 연결을 쓰므로 풀 크기는 2 이상이어야 한다.
  await withLock(pool, log, async (client) => {
    await ensureRecordTable(client)

    // core 파일을 적용하기 전에 모드를 정한다. 0001이 core.db_mode를 읽는다.
    const mode = await ensureDbMode(client)
    log(`DB 모드: ${mode}`)

    // 잠금을 잡은 뒤 계획해야 먼저 끝난 실행기의 기록을 본다.
    const planned = await planMigrations(client, sources, 'reject')
    await asOwner(client, mode, async () => {
      for (const { source, steps } of planned) {
        const baselineSteps = steps.filter((s) => s.baselineOnly)
        if (baselineSteps.length > 0) {
          // 기준선 채택은 한 번에 기록한다. 중간에 멈추면 다음 실행이 같은 메이저로 보고 기준선 파일을 실행해 버린다.
          await inTransaction(client, async () => {
            for (const { file } of baselineSteps) await client.query(INSERT_RECORD, recordParams(source, file))
          })
          log(`${source.name} ${source.major}.x 기준선 ${baselineSteps.length}건 기록`)
        }
        for (const { file } of steps.filter((s) => !s.baselineOnly)) {
          await applyStep(client, source, file)
          applied.push(`${source.name} ${file.name}`)
          log(`적용: ${source.name} ${file.name}`)
        }
      }
    })

    if (applied.length === 0) log('적용할 마이그레이션이 없습니다.')

    // 서비스 훅은 잠금 연결이 아닌 풀의 다른 연결(로그인 사용자)로 돈다.
    if (service) {
      log(`서비스 마이그레이션 실행: ${service.name}`)
      await service.migrate({ pool })
    }
  })

  return { applied }
}
