import type pg from 'pg'
import { MigrationError } from './errors.ts'
import { ensureRecordTable } from './migrations/record-table.ts'

/** ADR-0008 「DB 모드」. `roles`는 app_owner/app_user/app_system 역할로, `single`은 로그인 사용자 하나로 RLS를 건다. */
export type DbMode = 'roles' | 'single'

const ROLES = ['app_owner', 'app_user', 'app_system'] as const

type Queryable = { query: pg.Pool['query'] }

/** `core.db_mode`가 없으면(마이그레이션 전) null. */
export async function getDbMode(q: Queryable): Promise<DbMode | null> {
  const exists = await q.query("SELECT to_regclass('core.db_mode') IS NOT NULL AS ok")
  if (!exists.rows[0].ok) return null
  const res = await q.query<{ mode: DbMode }>('SELECT mode FROM core.db_mode')
  return res.rows[0]?.mode ?? null
}

/**
 * DB 모드를 정해 `core.db_mode`에 기록하고 돌려준다. 이미 기록돼 있으면 그 값을 쓴다(한 번 정하면 바꾸지 않는다).
 * `runMigrations`가 잠금 연결에서 core 파일을 적용하기 전에 부른다. 풀을 넘기면 연결 하나를 빌려 쓴다.
 */
export async function ensureDbMode(db: pg.Pool | pg.PoolClient): Promise<DbMode> {
  // instanceof는 pg 사본이 둘이면 틀리므로 release 유무로 구분한다.
  if ('release' in db && typeof db.release === 'function') return ensureOn(db)
  const client = await (db as pg.Pool).connect()
  try {
    return await ensureOn(client)
  } finally {
    client.release()
  }
}

async function ensureOn(client: pg.PoolClient): Promise<DbMode> {
  await client.query('BEGIN')
  try {
    // 기록 테이블도 여기서 만들어야 아래 GRANT가 호출 순서와 상관없이 걸린다.
    await ensureRecordTable(client)
    // id 열은 한 행만 들어가게 하려고 둔다.
    await client.query(`CREATE TABLE IF NOT EXISTS core.db_mode (
      id boolean PRIMARY KEY DEFAULT true CHECK (id),
      mode text NOT NULL CHECK (mode IN ('roles', 'single'))
    )`)
    const recorded = await client.query<{ mode: DbMode }>('SELECT mode FROM core.db_mode')
    let mode = recorded.rows[0]?.mode
    if (!mode) {
      mode = await decideMode(client)
      if (mode === 'roles') await grantCoreToOwner(client)
      await client.query('INSERT INTO core.db_mode (mode) VALUES ($1)', [mode])
    }
    if (mode === 'roles') await assertRoles(client)
    await client.query('COMMIT')
    return mode
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw e
  }
}

/**
 * 슈퍼유저면 역할을 만들고(이미 있으면 그대로 쓴다) 현재 사용자에게 준다.
 * 슈퍼유저가 아니면 세 역할이 이미 있고 모두 `SET ROLE`할 수 있을 때만 roles다.
 * PG16부터 CREATEROLE 사용자는 BYPASSRLS 역할을 만들 수 없고 자기가 만든 역할의 SET 권한도 기본으로 받지 않으므로, 역할 생성은 슈퍼유저에게만 맡긴다.
 */
async function decideMode(client: pg.PoolClient): Promise<DbMode> {
  const su = await client.query<{ super: boolean }>('SELECT rolsuper AS super FROM pg_roles WHERE rolname = current_user')
  if (su.rows[0]?.super) {
    // 역할은 클러스터 전체에 하나다. 같은 서버의 다른 DB가 먼저 만들었을 수 있다.
    // 마이그레이션 잠금(advisory lock)은 DB마다 따로라, 여러 DB가 동시에 처음 실행되면 CREATE ROLE과 GRANT가 부딪친다.
    // 모든 DB가 함께 쓰는 카탈로그 pg_authid를 잠가 차례로 돌게 한다. 읽기(로그인 등)는 막지 않고 COMMIT에서 풀린다.
    await client.query('LOCK TABLE pg_catalog.pg_authid IN SHARE ROW EXCLUSIVE MODE')
    await client.query(`DO $$
      BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_owner') THEN CREATE ROLE app_owner NOLOGIN; END IF;
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_user') THEN CREATE ROLE app_user NOLOGIN; END IF;
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_system') THEN CREATE ROLE app_system NOLOGIN BYPASSRLS; END IF;
      END
    $$`)
    // 슈퍼유저는 멤버가 아니어도 SET ROLE할 수 있지만, 나중에 슈퍼유저 권한을 거둬도 동작하도록 명시적으로 준다.
    await client.query('GRANT app_owner, app_user, app_system TO CURRENT_USER WITH INHERIT TRUE, SET TRUE')
    return 'roles'
  }
  const usable = await client.query<{ n: string }>(
    "SELECT count(*) AS n FROM pg_roles WHERE rolname = ANY($1) AND pg_has_role(current_user, oid, 'SET')",
    [ROLES],
  )
  return Number(usable.rows[0]?.n) === ROLES.length ? 'roles' : 'single'
}

/**
 * 스키마 `core`와 기록 테이블은 모드를 정하기 전에 로그인 사용자가 만들었으므로 그 사용자 소유다.
 * core 파일은 app_owner로 실행되므로 스키마에 객체를 만들 수 있게(CREATE) 하고, 기록 행을 넣을 수 있게 한다.
 * 0001이 app_user/app_system에 스키마 USAGE를 주므로 USAGE에만 GRANT OPTION을 준다.
 */
async function grantCoreToOwner(client: pg.PoolClient): Promise<void> {
  await client.query('GRANT CREATE ON SCHEMA core TO app_owner')
  await client.query('GRANT USAGE ON SCHEMA core TO app_owner WITH GRANT OPTION')
  await client.query('GRANT SELECT, INSERT ON core.schema_migrations TO app_owner')
  await client.query('GRANT SELECT ON core.db_mode TO app_owner')
}

/** 역할 속성이 어긋나 있으면 격리가 깨지므로 시작하지 않는다(미리 만들어 둔 역할 포함). */
async function assertRoles(client: pg.PoolClient): Promise<void> {
  const res = await client.query<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean; can_set: boolean }>(
    "SELECT rolname, rolsuper, rolbypassrls, pg_has_role(current_user, oid, 'SET') AS can_set FROM pg_roles WHERE rolname = ANY($1)",
    [ROLES],
  )
  const byName = new Map(res.rows.map((r) => [r.rolname, r]))
  for (const name of ROLES) {
    const role = byName.get(name)
    if (!role) throw new MigrationError(`roles 모드인데 DB 역할 ${name}이(가) 없습니다.`)
    if (!role.can_set) throw new MigrationError(`현재 사용자가 DB 역할 ${name}(으)로 SET ROLE할 수 없습니다.`)
  }
  const user = byName.get('app_user')!
  if (user.rolsuper || user.rolbypassrls) {
    throw new MigrationError('DB 역할 app_user가 SUPERUSER 또는 BYPASSRLS입니다. 테넌트 격리가 깨지므로 시작하지 않습니다.')
  }
  if (!byName.get('app_system')!.rolbypassrls) {
    throw new MigrationError('DB 역할 app_system에 BYPASSRLS가 없습니다.')
  }
}
