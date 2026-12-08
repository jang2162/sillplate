import { sql } from 'kysely'
import type { Kysely, Transaction } from 'kysely'
import type { DbMode } from './mode.ts'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function assertMode(mode: DbMode): void {
  if (mode !== 'roles' && mode !== 'single') throw new TypeError(`알 수 없는 DB 모드입니다: ${String(mode)}`)
}

/**
 * 조직 하나의 행만 보이는 트랜잭션에서 `fn`을 실행한다(ADR-0002 2.5).
 * roles 모드는 app_user(RLS 적용)로 바꾸고, 두 모드 모두 이 트랜잭션에서만 `app.org_id`를 설정한다.
 */
export async function withTenant<T>(db: Kysely<any>, orgId: string, fn: (trx: Transaction<any>) => Promise<T>, mode: DbMode): Promise<T> {
  assertMode(mode)
  if (typeof orgId !== 'string' || !UUID.test(orgId)) throw new TypeError('orgId는 UUID여야 합니다.')
  return db.transaction().execute(async (trx) => {
    if (mode === 'roles') await sql`SET LOCAL ROLE app_user`.execute(trx)
    // 연결에 세션 단위로 app.system이 남아 있어도 single 모드 우회가 켜지지 않게 이 트랜잭션에서 끈다.
    await sql`SELECT set_config('app.org_id', ${orgId}, true), set_config('app.system', 'off', true)`.execute(trx)
    return fn(trx)
  })
}

/**
 * 조직을 가로지르는 시스템 작업 트랜잭션(삭제 작업, 집계 등). roles 모드는 app_system(BYPASSRLS),
 * single 모드는 `app.system = on`으로 우회한다. 패키지 밖에서는 `app.system`을 직접 설정하지 않는다(ADR-0005 7.2).
 */
export async function withSystem<T>(db: Kysely<any>, fn: (trx: Transaction<any>) => Promise<T>, mode: DbMode): Promise<T> {
  assertMode(mode)
  return db.transaction().execute(async (trx) => {
    if (mode === 'roles') await sql`SET LOCAL ROLE app_system`.execute(trx)
    else await sql`SELECT set_config('app.system', 'on', true)`.execute(trx)
    return fn(trx)
  })
}
