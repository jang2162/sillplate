import { sql } from 'kysely'
import type { Kysely, Transaction } from 'kysely'
import type { DbMode } from './mode.ts'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// 바뀐 역할(roles) 또는 로그인 사용자(single)가 RLS를 우회하는지. 슈퍼유저·BYPASSRLS는 FORCE RLS도 무시한다.
const BYPASS = sql<boolean>`(SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user)`

/** 던지면 트랜잭션이 롤백된다. 모드를 잘못 넘겼거나(roles DB에 single) 로그인 사용자가 우회 권한을 가진 경우다. */
function assertNoBypass(bypass: boolean | undefined): void {
  if (bypass !== false) {
    throw new Error('현재 DB 역할이 RLS를 우회하는 역할(SUPERUSER 또는 BYPASSRLS)입니다. DB 모드와 접속 사용자를 확인하세요.')
  }
}

function assertMode(mode: DbMode): void {
  if (mode !== 'roles' && mode !== 'single') throw new TypeError(`알 수 없는 DB 모드입니다: ${String(mode)}`)
}

/**
 * 조직 하나의 행만 보이는 트랜잭션에서 `fn`을 실행한다(ADR-0002 「행 수준 보안」).
 * roles 모드는 app_user(RLS 적용)로 바꾸고, 두 모드 모두 이 트랜잭션에서만 `app.org_id`를 설정한다.
 */
export async function withTenant<T>(db: Kysely<any>, orgId: string, fn: (trx: Transaction<any>) => Promise<T>, mode: DbMode): Promise<T> {
  assertMode(mode)
  if (typeof orgId !== 'string' || !UUID.test(orgId)) throw new TypeError('orgId는 UUID여야 합니다.')
  return db.transaction().execute(async (trx) => {
    if (mode === 'roles') await sql`SET LOCAL ROLE app_user`.execute(trx)
    // 연결에 세션 단위로 app.system이 남아 있어도 single 모드 우회가 켜지지 않게 이 트랜잭션에서 끈다.
    // 우회 역할 확인을 같은 문장에 넣어 왕복을 늘리지 않는다.
    const res = await sql<{
      bypass: boolean
    }>`SELECT set_config('app.org_id', ${orgId}, true), set_config('app.system', 'off', true), ${BYPASS} AS bypass`.execute(trx)
    assertNoBypass(res.rows[0]?.bypass)
    return fn(trx)
  })
}

/**
 * 조직을 가로지르는 시스템 작업 트랜잭션(삭제 작업, 집계 등). roles 모드는 app_system(BYPASSRLS),
 * single 모드는 `app.system = on`으로 우회한다. 패키지 밖에서는 `app.system`을 직접 설정하지 않는다(ADR-0005 「DB 역할」).
 */
export async function withSystem<T>(db: Kysely<any>, fn: (trx: Transaction<any>) => Promise<T>, mode: DbMode): Promise<T> {
  assertMode(mode)
  return db.transaction().execute(async (trx) => {
    if (mode === 'roles') {
      // app_system은 BYPASSRLS로 우회하는 것이 설계다.
      await sql`SET LOCAL ROLE app_system`.execute(trx)
    } else {
      // single 모드의 시스템 우회는 정책의 app.system 조건으로만 한다. 로그인 사용자가 우회 역할이면
      // 모드가 잘못 넘어왔거나 같은 연결의 withTenant가 막히는 구성이므로 여기서도 거부한다.
      const res = await sql<{ bypass: boolean }>`SELECT set_config('app.system', 'on', true), ${BYPASS} AS bypass`.execute(trx)
      assertNoBypass(res.rows[0]?.bypass)
    }
    return fn(trx)
  })
}
