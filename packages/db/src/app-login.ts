import pg from 'pg'

const PRIVILEGES = ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] as const

export type AppLoginGrant = {
  /** `public.users`처럼 스키마까지 적는다. SQL에 적는 그대로 읽으므로 대문자가 있는 이름은 따옴표로 감싼다(`public."userAccount"`). */
  tables: string[]
  privileges: (typeof PRIVILEGES)[number][]
  /**
   * `org_id`가 있지만 조직을 정하기 전에 읽어야 하는 테이블(멤버 목록 등)이면 `true`.
   * 적지 않으면 `org_id`가 있는 테이블을 거절한다. 권한을 주면 `withTenant`를 빠뜨린 쿼리가 오류로 드러나지 않는다.
   */
  beforeOrg?: boolean
}

export type GrantAppLoginOptions = {
  /** `migrate`를 실행하는 로그인의 풀. 비밀번호를 주려면 역할을 만들 수 있어야 한다. */
  pool: pg.Pool
  login: string
  /** 주면 없는 로그인을 만들고 비밀번호를 이 값으로 맞춘다. 없거나 비었으면 로그인은 건드리지 않는다. */
  password?: string
  /** 로그인이 `withTenant`·`withSystem` 밖에서 직접 쓰는 테이블(마이그레이션 기록, 로그인 테이블 등). */
  grants?: AppLoginGrant[]
}

type Table = { schema: string; name: string; hasOrg: boolean; sequences: string[] }

/**
 * 앱(serve) 전용 DB 로그인을 만들고 필요한 권한만 준다(ADR-0010 「앱 전용 DB 로그인」). 두 번 불러도 된다.
 * 트랜잭션 하나로 돈다. RLS를 우회하는 로그인이면 거절되고 비밀번호도 되돌아간다. DB 모드가 `roles`일 때만 쓸 수 있다.
 * 목록에서 뺀 권한을 거두지는 않는다.
 */
export async function grantAppLogin(opts: GrantAppLoginOptions): Promise<void> {
  const { pool, login, password, grants = [] } = opts
  if (!login) throw new TypeError('login이 비었습니다.')
  for (const { privileges } of grants) {
    const unknown = privileges.find((p) => !PRIVILEGES.includes(p))
    if (unknown !== undefined || privileges.length === 0) throw new TypeError(`줄 수 없는 권한입니다: ${String(unknown ?? '(없음)')}`)
  }
  const role = pg.escapeIdentifier(login)

  const client = await pool.connect()
  let broken: Error | undefined
  try {
    await client.query('BEGIN')
    const exists = (await client.query('SELECT FROM pg_roles WHERE rolname = $1', [login])).rowCount === 1
    if (password) {
      // 역할을 고치는 문장은 매개변수를 받지 않는다.
      await client.query(`${exists ? 'ALTER' : 'CREATE'} ROLE ${role} LOGIN PASSWORD ${pg.escapeLiteral(password)}`)
    } else if (!exists) {
      throw new Error(`DB 로그인 ${login}이(가) 없습니다. 먼저 만들거나 비밀번호를 주세요.`)
    }
    await client.query('SELECT core.grant_app_login($1::regrole)', [role])
    // 새로 만든 DB가 아니면 public이 모두에게 열려 있지 않을 수 있다. withTenant·withSystem의 역할도 써야 한다.
    await client.query('GRANT USAGE ON SCHEMA public TO app_user, app_system')

    for (const { tables, privileges, beforeOrg } of grants) {
      for (const written of tables) {
        const table = await findTable(client, written)
        if (table.hasOrg && !beforeOrg) {
          throw new Error(
            `${written}에는 org_id가 있어 로그인에 권한을 주지 않습니다. withTenant로 읽거나, 조직을 정하기 전에 읽는 테이블이면 beforeOrg: true를 적으세요.`,
          )
        }
        const schema = pg.escapeIdentifier(table.schema)
        await client.query(`GRANT USAGE ON SCHEMA ${schema} TO ${role}`)
        await client.query(`GRANT ${privileges.join(', ')} ON ${schema}.${pg.escapeIdentifier(table.name)} TO ${role}`)
        if (privileges.includes('INSERT')) {
          for (const sequence of table.sequences) await client.query(`GRANT USAGE ON SEQUENCE ${sequence} TO ${role}`)
        }
      }
    }
    await client.query('COMMIT')
  } catch (e) {
    await client.query('ROLLBACK').catch((err: Error) => {
      broken = err
    })
    throw e
  } finally {
    client.release(broken)
  }
}

async function findTable(client: pg.PoolClient, written: string): Promise<Table> {
  const { rows } = await client.query<Table>(
    `SELECT n.nspname AS schema, c.relname AS name,
       EXISTS (SELECT FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'org_id' AND NOT a.attisdropped) AS "hasOrg",
       ARRAY(SELECT format('%I.%I', sn.nspname, s.relname) FROM pg_depend d
         JOIN pg_class s ON s.oid = d.objid AND s.relkind = 'S' JOIN pg_namespace sn ON sn.oid = s.relnamespace
         WHERE d.classid = 'pg_class'::regclass AND d.refclassid = 'pg_class'::regclass
           AND d.refobjid = c.oid AND d.deptype IN ('a', 'i')) AS sequences
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.oid = to_regclass($1)`,
    [written],
  )
  if (!rows[0]) throw new Error(`권한을 줄 테이블이 없습니다: ${written}`)
  return rows[0]
}
