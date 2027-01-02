import { CompiledQuery } from 'kysely'
import type { Kysely, Transaction } from 'kysely'
import type pg from 'pg'
import type { DbMode } from './mode.ts'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const ISOLATION_LEVELS = ['read committed', 'repeatable read', 'serializable'] as const

export type TransactionOptions = {
  /** 트랜잭션의 격리 수준. 없으면 DB의 기본값(보통 `read committed`). 여러 테이블을 한 시점으로 읽을 때 `repeatable read`를 쓴다. */
  isolationLevel?: (typeof ISOLATION_LEVELS)[number]
}

/** `query` 하나만 쓰는 연결. `pg`의 연결과, Kysely의 트랜잭션을 감싼 것이 모두 이 모양이다. */
export type QueryClient = { query(text: string, params?: unknown[]): Promise<{ rows: any[] }> }

export type TenantOptions = TransactionOptions & {
  /**
   * 조직으로 좁히기 **전에**, 같은 트랜잭션에서 부른다. 로그인 역할 그대로라 조직별이 아닌 표(세션)를 읽고 잠글 수 있다.
   * 던지면 `fn`을 부르지 않고 되돌린다. 좁힌 뒤에는 그 표를 다시 읽을 수 없으므로, 여기서 잠근 것은 커밋할 때까지 믿는다.
   * 조직별 표는 여기서 읽지 않는다. 조직이 정해지지 않아 아무 행도 보이지 않거나 권한 오류가 난다.
   */
  before?: (client: QueryClient) => Promise<unknown>
}

/** 열린 트랜잭션에서 문장 하나를 보낸다. Kysely와 pg 연결이 같은 코드로 역할과 조직을 정하게 하는 자리다. */
type Execute = QueryClient['query']

// 바뀐 역할(roles) 또는 로그인 사용자(single)가 RLS를 우회하는지. 슈퍼유저·BYPASSRLS는 FORCE RLS도 무시한다.
const BYPASS = '(SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) AS bypass'

/** 던지면 트랜잭션이 롤백된다. 모드를 잘못 넘겼거나(roles DB에 single) 로그인 사용자가 우회 권한을 가진 경우다. */
function assertNoBypass(row: unknown): void {
  if ((row as { bypass?: boolean } | undefined)?.bypass !== false) {
    throw new Error('현재 DB 역할이 RLS를 우회하는 역할(SUPERUSER 또는 BYPASSRLS)입니다. DB 모드와 접속 사용자를 확인하세요.')
  }
}

function assertMode(mode: DbMode): void {
  if (mode !== 'roles' && mode !== 'single') throw new TypeError(`알 수 없는 DB 모드입니다: ${String(mode)}`)
}

function assertOrgId(orgId: string): void {
  if (typeof orgId !== 'string' || !UUID.test(orgId)) throw new TypeError('orgId는 UUID여야 합니다.')
}

function assertIsolationLevel({ isolationLevel }: TransactionOptions): void {
  if (isolationLevel !== undefined && !ISOLATION_LEVELS.includes(isolationLevel)) {
    throw new TypeError(`알 수 없는 격리 수준입니다: ${String(isolationLevel)}`)
  }
}

const startTenant =
  (orgId: string, mode: DbMode, { before }: TenantOptions) =>
  async (execute: Execute): Promise<void> => {
    await before?.({ query: execute })
    await enterTenant(execute, orgId, mode)
  }

async function enterTenant(execute: Execute, orgId: string, mode: DbMode): Promise<void> {
  if (mode === 'roles') await execute('SET LOCAL ROLE app_user')
  // 연결에 세션 단위로 app.system이 남아 있어도 single 모드 우회가 켜지지 않게 이 트랜잭션에서 끈다.
  // 우회 역할 확인을 같은 문장에 넣어 왕복을 늘리지 않는다.
  const res = await execute(`SELECT set_config('app.org_id', $1, true), set_config('app.system', 'off', true), ${BYPASS}`, [orgId])
  assertNoBypass(res.rows[0])
}

async function enterSystem(execute: Execute, mode: DbMode): Promise<void> {
  if (mode === 'roles') {
    // app_system은 BYPASSRLS로 우회하는 것이 설계다.
    await execute('SET LOCAL ROLE app_system')
    return
  }
  // single 모드의 시스템 우회는 정책의 app.system 조건으로만 한다. 로그인 사용자가 우회 역할이면
  // 모드가 잘못 넘어왔거나 같은 연결의 withTenant가 막히는 구성이므로 여기서도 거부한다.
  const res = await execute(`SELECT set_config('app.system', 'on', true), ${BYPASS}`)
  assertNoBypass(res.rows[0])
}

const viaKysely =
  (db: Kysely<any>): Execute =>
  (text, params = []) =>
    db.executeQuery(CompiledQuery.raw(text, params))

async function inKysely<T>(
  db: Kysely<any>,
  opts: TransactionOptions,
  enter: (execute: Execute) => Promise<void>,
  fn: (trx: Transaction<any>) => Promise<T>,
): Promise<T> {
  assertIsolationLevel(opts)
  const builder = db.transaction()
  return (opts.isolationLevel ? builder.setIsolationLevel(opts.isolationLevel) : builder).execute(async (trx) => {
    await enter(viaKysely(trx))
    return fn(trx)
  })
}

/**
 * 조직 하나의 행만 보이는 트랜잭션에서 `fn`을 실행한다(ADR-0002 「행 수준 보안」).
 * roles 모드는 app_user(RLS 적용)로 바꾸고, 두 모드 모두 이 트랜잭션에서만 `app.org_id`를 설정한다.
 */
export async function withTenant<T>(
  db: Kysely<any>,
  orgId: string,
  fn: (trx: Transaction<any>) => Promise<T>,
  mode: DbMode,
  opts: TenantOptions = {},
): Promise<T> {
  assertMode(mode)
  assertOrgId(orgId)
  return inKysely(db, opts, startTenant(orgId, mode, opts), fn)
}

/**
 * 조직을 가로지르는 시스템 작업 트랜잭션(삭제 작업, 집계 등). roles 모드는 app_system(BYPASSRLS),
 * single 모드는 `app.system = on`으로 우회한다. 패키지 밖에서는 `app.system`을 직접 설정하지 않는다(ADR-0005 「DB 역할」).
 */
export async function withSystem<T>(
  db: Kysely<any>,
  fn: (trx: Transaction<any>) => Promise<T>,
  mode: DbMode,
  opts: TransactionOptions = {},
): Promise<T> {
  assertMode(mode)
  return inKysely(db, opts, (execute) => enterSystem(execute, mode), fn)
}

async function inClient<T>(
  pool: pg.Pool,
  opts: TransactionOptions,
  enter: (execute: Execute) => Promise<void>,
  fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  assertIsolationLevel(opts)
  const client = await pool.connect()
  // COMMIT이나 ROLLBACK이 실패하면 역할과 조직이 남은 트랜잭션이 열려 있을 수 있다. 그 연결은 풀에 돌려주지 않는다.
  let broken: Error | undefined
  const end = async (statement: 'COMMIT' | 'ROLLBACK') => {
    try {
      await client.query(statement)
    } catch (e) {
      broken = e instanceof Error ? e : new Error(String(e))
      throw e
    }
  }
  try {
    // 격리 수준은 BEGIN에 싣는다. 질의를 하나라도 한 뒤에는 PostgreSQL이 바꾸기를 거절한다.
    await client.query(opts.isolationLevel ? `BEGIN ISOLATION LEVEL ${opts.isolationLevel}` : 'BEGIN')
    let result: T
    try {
      await enter((text, params) => client.query(text, params))
      result = await fn(client)
    } catch (e) {
      // 원래 오류를 가리지 않는다.
      await end('ROLLBACK').catch(() => undefined)
      throw e
    }
    await end('COMMIT')
    return result
  } finally {
    client.release(broken)
  }
}

/**
 * Kysely가 아닌 도구(Drizzle, `pg`)로 쓰는 `withTenant`. 연결 하나를 빌려 트랜잭션을 열고 조직을 정한 뒤 `fn`에 준다.
 *
 * 트랜잭션의 시작과 끝은 이 함수가 맡는다. `fn` 안에서 `BEGIN`·`COMMIT`을 보내면 조직의 범위가 풀린다.
 * `drizzle({ client }).transaction()`도 그 둘을 보내므로 부르지 않는다. 연결은 `fn`이 끝나면 풀로 돌아가므로 밖에 두고 쓰지 않는다.
 */
export async function withTenantClient<T>(
  pool: pg.Pool,
  orgId: string,
  fn: (client: pg.PoolClient) => Promise<T>,
  mode: DbMode,
  opts: TenantOptions = {},
): Promise<T> {
  assertMode(mode)
  assertOrgId(orgId)
  return inClient(pool, opts, startTenant(orgId, mode, opts), fn)
}

/**
 * 이미 열린 트랜잭션을 조직 하나로 좁힌다. 트랜잭션을 스스로 여는 core 패키지가 서비스의 함수를 그 안에서 부를 때 쓴다.
 * 서비스는 `withTenant`·`withTenantClient`를 쓴다. 좁힌 것은 트랜잭션이 끝날 때 풀린다.
 * 트랜잭션 밖에서 부르면 조직이 정해지지 않아 RLS가 아무 행도 보여 주지 않는다.
 */
export async function enterTenantClient(client: pg.ClientBase, orgId: string, mode: DbMode): Promise<void> {
  assertMode(mode)
  assertOrgId(orgId)
  await enterTenant((text, params) => client.query(text, params), orgId, mode)
}

/** Kysely가 아닌 도구로 쓰는 `withSystem`. 지킬 것은 `withTenantClient`와 같다. */
export async function withSystemClient<T>(
  pool: pg.Pool,
  fn: (client: pg.PoolClient) => Promise<T>,
  mode: DbMode,
  opts: TransactionOptions = {},
): Promise<T> {
  assertMode(mode)
  return inClient(pool, opts, (execute) => enterSystem(execute, mode), fn)
}

/**
 * **마이그레이션에서만 쓴다.** RLS를 켠 테이블의 행을 모든 조직에 걸쳐 읽거나 고친다.
 * 테이블의 주인도 정책을 따르므로(`FORCE`), 감싸지 않은 `UPDATE`는 `single` 모드에서 오류 없이 0행을 고치고 성공으로 끝난다.
 *
 * 이미 열린 트랜잭션 안에서 돈다. 스키마를 바꾸는 문장은 밖에서 한다. `roles` 모드의 안쪽 역할(app_system)은 테이블의 주인이 아니다.
 * 요청을 처리하는 코드는 `withTenant`·`withSystem`을 쓴다.
 */
export async function withAllOrgs<DB, T>(db: Kysely<DB>, work: (trx: Kysely<DB>) => Promise<T>): Promise<T> {
  if (!db.isTransaction) throw new Error('withAllOrgs는 열린 트랜잭션 안에서만 쓸 수 있습니다.')
  const execute = viaKysely(db)
  const { rows } = await execute(
    "SELECT (SELECT mode FROM core.db_mode) AS mode, current_setting('role') AS role, current_setting('app.system', true) AS system",
  )
  const { mode, role, system } = rows[0] as { mode: DbMode | null; role: string; system: string | null }
  if (mode === null) throw new Error('core.db_mode가 없습니다. core 마이그레이션을 먼저 실행하세요.')

  const restore = () =>
    mode === 'roles'
      ? execute("SELECT set_config('role', $1, true)", [role])
      : execute("SELECT set_config('app.system', $1, true)", [system ?? ''])
  if (mode === 'roles') await execute('SET LOCAL ROLE app_system')
  else await execute("SELECT set_config('app.system', 'on', true)")
  let result: T
  try {
    result = await work(db)
  } catch (e) {
    // 부른 쪽이 오류를 잡고 이어 갈 수 있어 되돌려 본다. 트랜잭션이 이미 실패했으면 이 문장도 실패하고, 어차피 롤백된다.
    await restore().catch(() => undefined)
    throw e
  }
  await restore()
  return result
}
