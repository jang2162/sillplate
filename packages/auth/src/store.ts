import { DEFAULT_ORG_ID, DEFAULT_ORG_SLUG } from '@sillplate/config'
import type pg from 'pg'
import { v7 as uuidv7 } from 'uuid'
import { placeholderEmail } from './engine.ts'

/** 풀이나 열린 트랜잭션의 연결. */
export type Queryable = Pick<pg.ClientBase, 'query'>

export type SignInPolicy = 'password' | 'password_and_second_factor'

/** 키의 유효 기간. 견주는 것도 DB의 시계로 한다. 서버와 DB의 시계가 달라도 24시간이다. */
const KEY_LIFETIME = "interval '24 hours'"

export async function inTransaction<T>(pool: pg.Pool, work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect()
  // COMMIT이나 ROLLBACK이 실패한 연결에는 트랜잭션이 열려 있을 수 있다. 풀에 돌려주지 않는다.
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
    await client.query('BEGIN')
    let result: T
    try {
      result = await work(client)
    } catch (e) {
      await end('ROLLBACK').catch(() => undefined) // 원래 오류를 가리지 않는다.
      throw e
    }
    await end('COMMIT')
    return result
  } finally {
    client.release(broken)
  }
}

export type Instance = {
  completed: boolean
  adopted: boolean
  key: { hash: Buffer; expiresAt: Date; expired: boolean } | null
}

/** `lock`은 첫 설정을 마치는 트랜잭션에서만 쓴다. 동시에 마치려는 둘을 차례로 세운다. */
export async function readInstance(q: Queryable, opts: { lock?: boolean } = {}): Promise<Instance> {
  const { rows } = await q.query<{ completed: boolean; adopted: boolean; hash: Buffer | null; expires_at: Date; expired: boolean }>(
    `SELECT setup_completed_at IS NOT NULL AS completed, adopted_at IS NOT NULL AS adopted,
       setup_key_hash AS hash, setup_key_expires_at AS expires_at, setup_key_expires_at <= now() AS expired
     FROM core.instance${opts.lock ? ' FOR UPDATE' : ''}`,
  )
  const row = rows[0]
  if (!row) throw new Error('core.instance의 줄이 없습니다. 지우면 첫 설정이 다시 열릴 수 있어 시작하지 않습니다.')
  const key = row.hash ? { hash: row.hash, expiresAt: row.expires_at, expired: row.expired } : null
  return { completed: row.completed, adopted: row.adopted, key }
}

/** 앞의 키를 밀어낸다. 첫 설정이 끝났으면 아무것도 하지 않고 false. */
export async function saveSetupKey(q: Queryable, hash: Buffer): Promise<boolean> {
  const { rowCount } = await q.query(
    `UPDATE core.instance SET setup_key_hash = $1, setup_key_expires_at = now() + ${KEY_LIFETIME} WHERE setup_completed_at IS NULL`,
    [hash],
  )
  return rowCount === 1
}

export async function completeSetup(q: Queryable, policy: SignInPolicy = 'password'): Promise<void> {
  await q.query(
    'UPDATE core.instance SET setup_completed_at = now(), setup_key_hash = NULL, setup_key_expires_at = NULL, sign_in_policy = $1 WHERE setup_completed_at IS NULL',
    [policy],
  )
}

export async function hasAccounts(q: Queryable): Promise<boolean> {
  return (await q.query('SELECT FROM core."user" LIMIT 1')).rowCount === 1
}

export type NewAccount = { username: string; role: 'admin' | 'user'; passwordHash: string }

/** 같은 이름이 있으면 null. */
export async function insertAccount(q: Queryable, { username, role, passwordHash }: NewAccount): Promise<string | null> {
  const id = uuidv7()
  const { rowCount } = await q.query(
    'INSERT INTO core."user" (id, username, name, email, role) VALUES ($1, $2, $2, $3, $4) ON CONFLICT (username) DO NOTHING',
    [id, username, placeholderEmail(id), role],
  )
  if (rowCount !== 1) return null
  await savePassword(q, id, passwordHash)
  return id
}

/** 비밀번호 수단이 없던 계정이면 만든다. */
export async function savePassword(q: Queryable, userId: string, hash: string): Promise<void> {
  await q.query(
    `INSERT INTO core.account (id, user_id, provider_id, account_id, password) VALUES ($1, $2, 'credential', $3, $4)
     ON CONFLICT (provider_id, account_id) DO UPDATE SET password = EXCLUDED.password, updated_at = now()`,
    [uuidv7(), userId, userId, hash],
  )
}

/** 이미 있으면 이름을 바꾸지 않는다. */
export async function insertDefaultOrganization(q: Queryable, name: string): Promise<void> {
  await q.query('INSERT INTO core.organization (id, slug, name) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING', [
    DEFAULT_ORG_ID,
    DEFAULT_ORG_SLUG,
    name,
  ])
}

/** 기본 조직이 없는 서버(자기 조직을 옮겨 온 서버)에서는 아무것도 하지 않는다. */
export async function joinDefaultOrganization(q: Queryable, userId: string, role: 'owner' | 'admin' | 'member'): Promise<void> {
  await q.query(
    `INSERT INTO core.member (id, org_id, user_id, role) SELECT $1, id, $3, $4 FROM core.organization WHERE id = $2
     ON CONFLICT (org_id, user_id) DO NOTHING`,
    [uuidv7(), DEFAULT_ORG_ID, userId, role],
  )
}

export type AccountRow = { id: string; username: string; email: string }

/** 로그인 입력으로 계정을 찾는다. `@`가 있으면 이메일이다. 이메일은 확인했거나 옮겨 오며 로그인에 쓰던 것만 본다. */
export async function findByLogin(q: Queryable, login: string): Promise<AccountRow | null> {
  const where = login.includes('@') ? 'email = $1 AND (email_verified OR email_sign_in)' : 'username = $1'
  return (await q.query<AccountRow>(`SELECT id, username, email FROM core."user" WHERE ${where}`, [login])).rows[0] ?? null
}

/** 계정이 하나뿐인 서버의 그 계정. 없거나 둘 이상이면 null. */
export async function findOnlyAccount(q: Queryable): Promise<AccountRow | null> {
  const { rows } = await q.query<AccountRow>('SELECT id, username, email FROM core."user" LIMIT 2')
  return rows.length === 1 ? rows[0]! : null
}

export async function findById(q: Queryable, id: string): Promise<(AccountRow & { passwordHash: string | null }) | null> {
  const { rows } = await q.query<AccountRow & { passwordHash: string | null }>(
    `SELECT u.id, u.username, u.email, a.password AS "passwordHash" FROM core."user" u
     LEFT JOIN core.account a ON a.user_id = u.id AND a.provider_id = 'credential' WHERE u.id = $1`,
    [id],
  )
  return rows[0] ?? null
}

/** `keep`이 있으면 그 세션만 남긴다. */
export async function deleteSessions(q: Queryable, userId: string, keep?: string): Promise<void> {
  await q.query('DELETE FROM core.session WHERE user_id = $1 AND id IS DISTINCT FROM $2::uuid', [userId, keep ?? null])
}

/** 그 사람에게 앞에 낸 링크를 밀어낸다. */
export async function saveRecoveryKey(q: Queryable, userId: string, hash: Buffer): Promise<void> {
  await q.query(
    `INSERT INTO core.one_time_link (id, purpose, user_id, key_hash, expires_at) VALUES ($1, 'recovery', $2, $3, now() + ${KEY_LIFETIME})
     ON CONFLICT (purpose, user_id) DO UPDATE SET key_hash = EXCLUDED.key_hash, expires_at = EXCLUDED.expires_at, created_at = now()`,
    [uuidv7(), userId, hash],
  )
}

export type RecoveryLink = { userId: string; username: string; expiresAt: Date }

/** 해시로 찾는다. 해시의 앞부분을 골라 만들 수 없어 찾는 시간으로 키를 알아낼 수 없다. */
export async function findRecovery(q: Queryable, hash: Buffer): Promise<RecoveryLink | null> {
  const { rows } = await q.query<RecoveryLink>(
    `SELECT l.user_id AS "userId", u.username, l.expires_at AS "expiresAt" FROM core.one_time_link l JOIN core."user" u ON u.id = l.user_id
     WHERE l.purpose = 'recovery' AND l.key_hash = $1 AND l.expires_at > now()`,
    [hash],
  )
  return rows[0] ?? null
}

/** 링크를 쓴다. 지운 사람만 true라 동시에 둘이 써도 한 명만 된다. */
export async function consumeRecovery(q: Queryable, hash: Buffer): Promise<boolean> {
  return (
    (await q.query("DELETE FROM core.one_time_link WHERE purpose = 'recovery' AND key_hash = $1 AND expires_at > now()", [hash]))
      .rowCount === 1
  )
}
