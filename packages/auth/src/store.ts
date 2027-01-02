import { DEFAULT_ORG_ID, DEFAULT_ORG_SLUG } from '@sillplate/config'
import type { QueryClient } from '@sillplate/db'
import type pg from 'pg'
import { v7 as uuidv7 } from 'uuid'
import type { SignInPolicy } from './contract.ts'
import { placeholderEmail } from './engine.ts'

/** 풀이나 열린 트랜잭션의 연결. */
export type Queryable = Pick<pg.ClientBase, 'query'>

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
  policy: SignInPolicy
  key: { hash: Buffer; expiresAt: Date; expired: boolean } | null
}

/** `lock`은 첫 설정을 마치거나 로그인 방식을 바꾸는 트랜잭션에서 쓴다. 동시에 하려는 둘을 차례로 세운다. */
export async function readInstance(q: Queryable, opts: { lock?: boolean } = {}): Promise<Instance> {
  const { rows } = await q.query<
    Pick<Instance, 'completed' | 'adopted' | 'policy'> & { hash: Buffer | null; expires_at: Date; expired: boolean }
  >(
    `SELECT setup_completed_at IS NOT NULL AS completed, adopted_at IS NOT NULL AS adopted, sign_in_policy AS policy,
       setup_key_hash AS hash, setup_key_expires_at AS expires_at, setup_key_expires_at <= now() AS expired
     FROM core.instance${opts.lock ? ' FOR UPDATE' : ''}`,
  )
  const row = rows[0]
  if (!row) throw new Error('core.instance의 줄이 없습니다. 지우면 첫 설정이 다시 열릴 수 있어 시작하지 않습니다.')
  const key = row.hash ? { hash: row.hash, expiresAt: row.expires_at, expired: row.expired } : null
  return { completed: row.completed, adopted: row.adopted, policy: row.policy, key }
}

/**
 * 수단을 더하거나 빼는 트랜잭션이 **맨 먼저** 부른다. 커밋할 때까지 방식이 바뀌지 않게 붙든다.
 * 방식을 바꾸는 명령과 엇갈리면, 필수인 서버에 비밀번호만으로 열리는 계정이 남는다. 늘 이 줄을 먼저 잠가야 서로 기다리다 멈추지 않는다.
 */
export async function holdPolicy(client: pg.ClientBase): Promise<SignInPolicy> {
  return (await client.query('SELECT sign_in_policy AS policy FROM core.instance FOR SHARE')).rows[0].policy
}

export async function setPolicy(q: Queryable, policy: SignInPolicy): Promise<void> {
  await q.query('UPDATE core.instance SET sign_in_policy = $1', [policy])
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

/** 처음 관리자와 명령으로 만드는 계정. 이메일이 없다. 같은 이름이 있으면 null. */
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

export type NewPerson = NewAccount & { name: string; email: string | null; emailVerified: boolean }

/**
 * 서비스의 트랜잭션에서 만드는 계정. 이름이나 이메일이 이미 있으면 무엇이 겹쳤는지 돌려준다.
 * 오류를 내지 않으므로 서비스의 트랜잭션이 죽지 않는다. 같은 것을 동시에 넣은 사람이 있으면 그 사람이 끝날 때까지 기다린다.
 */
export async function insertPerson(q: Queryable, person: NewPerson): Promise<{ id: string } | { taken: 'username' | 'email' }> {
  const { username, name, email, emailVerified, role, passwordHash } = person
  const id = uuidv7()
  const { rowCount } = await q.query(
    `INSERT INTO core."user" (id, username, name, email, email_verified, email_sign_in, role)
     VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING`,
    [id, username, name, email ?? placeholderEmail(id), email !== null && emailVerified, email !== null && !emailVerified, role],
  )
  if (rowCount === 1) {
    await savePassword(q, id, passwordHash)
    return { id }
  }
  const same = await q.query('SELECT FROM core."user" WHERE username = $1', [username])
  return { taken: same.rowCount === 1 ? 'username' : 'email' }
}

/** 그 글자로 시작하는 사용자 이름. */
export async function usernamesLike(q: Queryable, prefix: string): Promise<Set<string>> {
  const { rows } = await q.query<{ username: string }>('SELECT username FROM core."user" WHERE starts_with(username, $1)', [prefix])
  return new Set(rows.map((r) => r.username))
}

/** `user.second_factor`인 계정의 해시 앞에 붙인다. 까닭은 `migrations/0002_second_factor.sql`에 있다. 읽을 때는 이 파일이 뗀다. */
const LOCKED = 'second-factor:'

/** 비밀번호 수단이 없던 계정이면 만든다. */
export async function savePassword(q: Queryable, userId: string, hash: string): Promise<void> {
  await q.query(
    `INSERT INTO core.account (id, user_id, provider_id, account_id, password)
     SELECT $1, id, 'credential', $3, CASE WHEN second_factor THEN '${LOCKED}' ELSE '' END || $4 FROM core."user" WHERE id = $2
     ON CONFLICT (provider_id, account_id) DO UPDATE SET password = EXCLUDED.password, updated_at = now()`,
    [uuidv7(), userId, userId, hash],
  )
}

/** 트랜잭션이 끝날 때까지 비밀번호를 바꾸지 못하게 붙든다. 바꾸는 중이면 기다린다. 세션을 붙든 다음에 부른다. */
export async function holdPassword(client: pg.ClientBase, userId: string): Promise<void> {
  await client.query("SELECT FROM core.account WHERE user_id = $1 AND provider_id = 'credential' FOR SHARE", [userId])
}

/** 비밀번호만으로 들어올 수 있는 계정인지를 바꾼다. 저장된 해시의 앞글자도 함께 맞춘다. */
export async function setSecondFactor(q: Queryable, userId: string, on: boolean): Promise<void> {
  await q.query('UPDATE core."user" SET second_factor = $2, updated_at = now() WHERE id = $1', [userId, on])
  await q.query(
    `UPDATE core.account SET password = CASE WHEN $2 THEN '${LOCKED}' ELSE '' END || regexp_replace(password, '^${LOCKED}', '')
     WHERE user_id = $1 AND provider_id = 'credential'`,
    [userId, on],
  )
}

/** 패스키는 있지만 2단계 인증이 꺼진 계정을 모두 켠다. 지금 주소에서 쓸 수 있는 패스키만 센다. 못 쓰는 것으로 켜면 아무도 들어가지 못한다. */
export async function turnOnWithPasskeys(client: pg.ClientBase, rpId: string): Promise<void> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM core."user" u WHERE NOT second_factor
       AND EXISTS (SELECT FROM core.passkey p WHERE p.user_id = u.id AND p.rp_id = $1) ORDER BY id FOR NO KEY UPDATE`,
    [rpId],
  )
  for (const { id } of rows) await setSecondFactor(client, id, true)
}

export type AccountFactors = { username: string; secondFactor: boolean; recoveryCodes: number }

export async function listFactors(q: Queryable): Promise<AccountFactors[]> {
  const { rows } = await q.query<AccountFactors>(
    `SELECT username, second_factor AS "secondFactor",
       (SELECT count(*)::int FROM core.recovery_code c WHERE c.user_id = u.id) AS "recoveryCodes"
     FROM core."user" u ORDER BY username`,
  )
  return rows
}

/** 이미 있으면 이름을 바꾸지 않는다. */
export async function insertDefaultOrganization(q: Queryable, name: string): Promise<void> {
  await q.query('INSERT INTO core.organization (id, slug, name) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING', [
    DEFAULT_ORG_ID,
    DEFAULT_ORG_SLUG,
    name,
  ])
}

/** 기본 조직이 없는 서버(자기 조직을 옮겨 온 서버)에서는 아무것도 하지 않고 false. */
export async function joinDefaultOrganization(q: Queryable, userId: string, role: 'owner' | 'admin' | 'member'): Promise<boolean> {
  const { rowCount } = await q.query(
    `INSERT INTO core.member (id, org_id, user_id, role) SELECT $1, id, $3, $4 FROM core.organization WHERE id = $2
     ON CONFLICT (org_id, user_id) DO NOTHING`,
    [uuidv7(), DEFAULT_ORG_ID, userId, role],
  )
  return rowCount === 1
}

export type Membership = { id: string; role: 'owner' | 'admin' | 'member' | 'guest' }

export async function joinOrganization(q: Queryable, userId: string, { id, role }: Membership): Promise<void> {
  await q.query('INSERT INTO core.member (id, org_id, user_id, role) VALUES ($1, $2, $3, $4) ON CONFLICT (org_id, user_id) DO NOTHING', [
    uuidv7(),
    id,
    userId,
    role,
  ])
}

export type AccountRow = {
  id: string
  username: string
  name: string
  email: string
  role: 'admin' | 'user'
  /** 비밀번호만으로는 들어올 수 없다. */
  secondFactor: boolean
  /** 비밀번호를 정하지 않은 계정은 null. */
  passwordHash: string | null
}

const ACCOUNTS = `SELECT u.id, u.username, u.name, u.email, u.role, u.second_factor AS "secondFactor",
    regexp_replace(a.password, '^${LOCKED}', '') AS "passwordHash"
  FROM core."user" u LEFT JOIN core.account a ON a.user_id = u.id AND a.provider_id = 'credential'`

/** 로그인 입력으로 계정을 찾는다. `@`가 있으면 이메일이다. 이메일은 확인했거나 옮겨 오며 로그인에 쓰던 것만 본다. */
export async function findByLogin(q: Queryable, login: string): Promise<AccountRow | null> {
  const where = login.includes('@') ? 'u.email = $1 AND (u.email_verified OR u.email_sign_in)' : 'u.username = $1'
  return (await q.query<AccountRow>(`${ACCOUNTS} WHERE ${where}`, [login])).rows[0] ?? null
}

/** 계정이 하나뿐인 서버의 그 계정. 없거나 둘 이상이면 null. */
export async function findOnlyAccount(q: Queryable): Promise<AccountRow | null> {
  const { rows } = await q.query<AccountRow>(`${ACCOUNTS} LIMIT 2`)
  return rows.length === 1 ? rows[0]! : null
}

/**
 * `lock`은 비밀번호, 2단계 인증, 세션을 바꾸는 트랜잭션에서 쓴다. 동시에 바꾸려는 둘을 차례로 세운다.
 * 계정을 가리키는 줄을 넣는 쓰기(외래 키의 `FOR KEY SHARE`)는 세우지 않는다.
 */
export async function findById(q: Queryable, id: string, opts: { lock?: boolean } = {}): Promise<AccountRow | null> {
  // 잠그고 나서 따로 읽는다. 한 문장으로 하면 기다린 뒤에도 비밀번호는 기다리기 전의 것이 온다.
  if (opts.lock) await q.query('SELECT FROM core."user" WHERE id = $1 FOR NO KEY UPDATE', [id])
  return (await q.query<AccountRow>(`${ACCOUNTS} WHERE u.id = $1`, [id])).rows[0] ?? null
}

/** 그 계정의 비밀번호, 2단계 인증, 세션을 바꾸는 중이면 끝날 때까지 기다린다. */
export async function waitForChanges(q: Queryable, userId: string): Promise<void> {
  await q.query('SELECT FROM core."user" WHERE id = $1 FOR SHARE', [userId])
}

const idsOf = ({ rows }: { rows: { id: string }[] }) => rows.map((r) => r.id)

/**
 * **세션을 지우는 트랜잭션은 계정의 줄보다 세션을 먼저 잠근다.** 서비스의 저장은 세션을 붙든 채(`holdSession`) 계정을 기다릴 수 있다.
 * 거꾸로 잠그면 둘이 서로 기다린다. 여럿을 잠글 때는 번호 차례다. 로그인 방식(`core.instance`)은 세션보다 먼저 잠근다. 저장은 그 줄을 잠그지 않는다.
 */
const sessionsToEnd = (where: string) => `SELECT id FROM core.session WHERE ${where} ORDER BY id FOR UPDATE`
const OF_USER = 'user_id = $1 AND id IS DISTINCT FROM $2::uuid'
const WEAK = 'NOT second_factor'

/** 곧 지울 세션을 미리 잠근다. 계정을 먼저 봐야 지울지 정해지는 자리에서 계정을 잠그기 전에 부른다. */
export async function lockSessions(client: pg.ClientBase, userId: string, keep?: string): Promise<void> {
  await client.query(sessionsToEnd(OF_USER), [userId, keep ?? null])
}

/**
 * 세션을 끊는 트랜잭션이 맨 앞에서 부른다. **계정을 잠근 뒤에 세션을 지워야 한다.** 로그인은 세션을 만든 다음 `waitForChanges`로 기다렸다가
 * 확인한 것이 그대로인지 다시 본다. 잠그지 않고 지우면, 지운 뒤에 만들어진 세션이 기다리지 않고 지나간다.
 */
export async function lockToEndSessions(client: pg.ClientBase, userId: string, keep?: string): Promise<AccountRow | null> {
  await lockSessions(client, userId, keep)
  return findById(client, userId, { lock: true })
}

/** 2단계 인증을 거치지 않은 세션을 모두 잠근다. 계정을 켜기 전에 부른다. */
export async function lockWeakSessions(client: pg.ClientBase): Promise<void> {
  await client.query(sessionsToEnd(WEAK))
}

/** `keep`이 있으면 그 세션만 남긴다. 끊은 세션의 번호를 돌려준다. */
export async function deleteSessions(q: Queryable, userId: string, keep?: string): Promise<string[]> {
  return idsOf(
    await q.query<{ id: string }>(`DELETE FROM core.session WHERE id IN (${sessionsToEnd(OF_USER)}) RETURNING id`, [userId, keep ?? null]),
  )
}

/** 2단계 인증을 거치지 않은 세션을 모두 끊는다. */
export async function deleteWeakSessions(q: Queryable): Promise<string[]> {
  return idsOf(await q.query<{ id: string }>(`DELETE FROM core.session WHERE id IN (${sessionsToEnd(WEAK)}) RETURNING id`))
}

export async function deleteSession(q: Queryable, id: string): Promise<void> {
  await q.query('DELETE FROM core.session WHERE id = $1', [id])
}

/** 그 세션이 지금의 계정과 서버에서 통하는가. `s`는 세션, `u`는 그 계정이다. `auth.ts`의 `opens`와 같아야 한다. */
const OPENS = `(s.second_factor OR NOT (
  u.second_factor OR EXISTS (SELECT FROM core.instance WHERE sign_in_policy = 'password_and_second_factor')))`

/** 그 가운데 지금도 통하는 세션. */
export async function liveSessions(q: Queryable, ids: readonly string[]): Promise<string[]> {
  return idsOf(
    await q.query<{ id: string }>(
      `SELECT s.id FROM core.session s JOIN core."user" u ON u.id = s.user_id
       WHERE s.id = ANY($1::uuid[]) AND s.expires_at > now() AND ${OPENS}`,
      [ids],
    ),
  )
}

/**
 * 통하는 세션이면 트랜잭션이 끝날 때까지 지우지 못하게 붙든다. 지우는 중이면 그 결과를 기다려서 답한다.
 * 기한은 트랜잭션을 연 때가 아니라 지금의 시각으로 본다.
 */
export async function holdSession(client: QueryClient, id: string): Promise<boolean> {
  const { rows } = await client.query(
    `SELECT s.id FROM core.session s JOIN core."user" u ON u.id = s.user_id
     WHERE s.id = $1 AND s.expires_at > clock_timestamp() AND ${OPENS} FOR KEY SHARE OF s`,
    [id],
  )
  return rows.length === 1
}

/** 그 사람에게 앞에 낸 링크를 밀어낸다. */
export async function saveRecoveryKey(q: Queryable, userId: string, hash: Buffer, resetSecondFactor: boolean): Promise<void> {
  await q.query(
    `INSERT INTO core.one_time_link (id, purpose, user_id, key_hash, reset_second_factor, expires_at)
     VALUES ($1, 'recovery', $2, $3, $4, now() + ${KEY_LIFETIME})
     ON CONFLICT (purpose, user_id) DO UPDATE SET key_hash = EXCLUDED.key_hash, reset_second_factor = EXCLUDED.reset_second_factor,
       expires_at = EXCLUDED.expires_at, created_at = now()`,
    [uuidv7(), userId, hash, resetSecondFactor],
  )
}

export type RecoveryLink = { userId: string; username: string; expiresAt: Date; resetsSecondFactor: boolean }

/** 해시로 찾는다. 해시의 앞부분을 골라 만들 수 없어 찾는 시간으로 키를 알아낼 수 없다. */
export async function findRecovery(q: Queryable, hash: Buffer): Promise<RecoveryLink | null> {
  const { rows } = await q.query<RecoveryLink>(
    `SELECT l.user_id AS "userId", u.username, l.expires_at AS "expiresAt", l.reset_second_factor AS "resetsSecondFactor"
     FROM core.one_time_link l JOIN core."user" u ON u.id = l.user_id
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

/** 그 사람의 링크를 거둔다. 쓸 수 있는 링크가 있었으면 true. */
export async function deleteRecovery(q: Queryable, userId: string): Promise<boolean> {
  const { rows } = await q.query<{ usable: boolean }>(
    "DELETE FROM core.one_time_link WHERE purpose = 'recovery' AND user_id = $1 RETURNING expires_at > now() AS usable",
    [userId],
  )
  return rows[0]?.usable === true
}

export async function confirmSession(q: Queryable, sessionId: string, at: Date): Promise<void> {
  await q.query('UPDATE core.session SET confirmed_at = $2 WHERE id = $1', [sessionId, at])
}

/** 이 세션에서 방금 2단계 인증을 등록했다. 등록하며 가진 것을 보였으므로 거친 세션이 된다. */
export async function markSecondFactor(q: Queryable, sessionId: string): Promise<void> {
  await q.query('UPDATE core.session SET second_factor = true WHERE id = $1', [sessionId])
}

export async function findTotp(q: Queryable, userId: string): Promise<{ secret: string; createdAt: Date } | null> {
  const { rows } = await q.query('SELECT secret, created_at AS "createdAt" FROM core.totp WHERE user_id = $1', [userId])
  return rows[0] ?? null
}

/** 있던 것을 밀어낸다. `step`은 등록하며 확인한 코드다. 그 코드로 바로 로그인하지 못하게 쓴 것으로 적는다. */
export async function saveTotp(q: Queryable, userId: string, secret: string, step: number): Promise<void> {
  await q.query(
    `INSERT INTO core.totp (user_id, secret, last_step) VALUES ($1, $2, $3)
     ON CONFLICT (user_id) DO UPDATE SET secret = EXCLUDED.secret, last_step = EXCLUDED.last_step, created_at = now()`,
    [userId, secret, step],
  )
}

export type SealedSecret = { userId: string; username: string; secret: string }

/** 저장된 인증 앱의 비밀값. `userId`를 주면 그 사람의 것만. */
export async function listTotpSecrets(q: Queryable, userId?: string): Promise<SealedSecret[]> {
  const { rows } = await q.query<SealedSecret>(
    `SELECT t.user_id AS "userId", u.username, t.secret FROM core.totp t JOIN core."user" u ON u.id = t.user_id
     WHERE $1::uuid IS NULL OR t.user_id = $1 ORDER BY u.username`,
    [userId ?? null],
  )
  return rows
}

/** 암호문만 바꾼다. 그사이 다른 것으로 바뀌었으면 건드리지 않고 false. */
export async function resealTotp(q: Queryable, { userId, secret }: SealedSecret, next: string): Promise<boolean> {
  return (await q.query('UPDATE core.totp SET secret = $3 WHERE user_id = $1 AND secret = $2', [userId, secret, next])).rowCount === 1
}

/** 코드를 쓴 것으로 적는다. 이미 썼거나 더 새 코드를 쓴 뒤면 false. 동시에 둘이 와도 한 명만 된다. */
export async function useTotpStep(q: Queryable, userId: string, step: number): Promise<boolean> {
  return (await q.query('UPDATE core.totp SET last_step = $2 WHERE user_id = $1 AND last_step < $2', [userId, step])).rowCount === 1
}

export async function deleteTotp(q: Queryable, userId: string): Promise<boolean> {
  return (await q.query('DELETE FROM core.totp WHERE user_id = $1', [userId])).rowCount === 1
}

/** 앞의 것을 모두 지우고 새로 넣는다. 빈 목록이면 지우기만 한다. */
export async function replaceRecoveryCodes(q: Queryable, userId: string, hashes: Buffer[]): Promise<void> {
  await q.query('DELETE FROM core.recovery_code WHERE user_id = $1', [userId])
  await q.query('INSERT INTO core.recovery_code (user_id, code_hash) SELECT $1, unnest($2::bytea[])', [userId, hashes])
}

export async function countRecoveryCodes(q: Queryable, userId: string): Promise<number> {
  return Number((await q.query('SELECT count(*) AS n FROM core.recovery_code WHERE user_id = $1', [userId])).rows[0].n)
}

/** 지운 사람만 true라 한 번만 쓰인다. */
export async function consumeRecoveryCode(q: Queryable, userId: string, hash: Buffer): Promise<boolean> {
  return (await q.query('DELETE FROM core.recovery_code WHERE user_id = $1 AND code_hash = $2', [userId, hash])).rowCount === 1
}

export type PasskeyRow = {
  id: string
  userId: string
  credentialId: string
  publicKey: Buffer
  counter: number
  transports: string[]
  name: string
  createdAt: Date
  lastUsedAt: Date | null
}

const PASSKEYS = `SELECT id, user_id AS "userId", credential_id AS "credentialId", public_key AS "publicKey", counter::float8 AS counter,
    transports, name, created_at AS "createdAt", last_used_at AS "lastUsedAt" FROM core.passkey`

/** 지금 주소에서 쓸 수 있는 것만. */
export async function listPasskeys(q: Queryable, userId: string, rpId: string): Promise<PasskeyRow[]> {
  return (await q.query<PasskeyRow>(`${PASSKEYS} WHERE user_id = $1 AND rp_id = $2 ORDER BY created_at, id`, [userId, rpId])).rows
}

export async function findPasskey(q: Queryable, credentialId: string, rpId: string): Promise<PasskeyRow | null> {
  return (await q.query<PasskeyRow>(`${PASSKEYS} WHERE credential_id = $1 AND rp_id = $2`, [credentialId, rpId])).rows[0] ?? null
}

export type NewPasskey = Pick<PasskeyRow, 'userId' | 'credentialId' | 'counter' | 'transports' | 'name'> & {
  publicKey: Uint8Array
  rpId: string
  /** 옮겨 온 것만 준다(`adoptedPasskeyId`). */
  id?: string
  createdAt?: Date
}

/** 어느 계정이든 이미 등록한 것이면 false. */
export async function insertPasskey(q: Queryable, key: NewPasskey): Promise<boolean> {
  const { rowCount } = await q.query(
    `INSERT INTO core.passkey (id, user_id, credential_id, public_key, counter, transports, rp_id, name, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, coalesce($9, now())) ON CONFLICT (credential_id) DO NOTHING`,
    [
      key.id ?? uuidv7(),
      key.userId,
      key.credentialId,
      Buffer.from(key.publicKey),
      key.counter,
      key.transports,
      key.rpId,
      key.name,
      key.createdAt ?? null,
    ],
  )
  return rowCount === 1
}

export async function touchPasskey(q: Queryable, id: string, counter: number): Promise<void> {
  await q.query('UPDATE core.passkey SET counter = $2, last_used_at = now() WHERE id = $1', [id, counter])
}

/** `id`가 없으면 그 사람의 것을 모두 지운다. 남의 것은 지우지 못한다. */
export async function deletePasskeys(q: Queryable, userId: string, id?: string): Promise<number> {
  return (
    (await q.query('DELETE FROM core.passkey WHERE user_id = $1 AND ($2::uuid IS NULL OR id = $2)', [userId, id ?? null])).rowCount ?? 0
  )
}

/** `here`는 지금 주소에서 쓸 수 있는 패스키가 있는지, `elsewhere`는 다른 주소에서 등록한 것의 수다. */
export async function summarizePasskeys(q: Queryable, rpId: string): Promise<{ here: boolean; elsewhere: number }> {
  const { rows } = await q.query(
    'SELECT EXISTS (SELECT FROM core.passkey WHERE rp_id = $1) AS here, (SELECT count(*) FROM core.passkey WHERE rp_id <> $1)::int AS elsewhere',
    [rpId],
  )
  return rows[0]
}

/** challenge를 쓴 것으로 적는다. 이미 썼으면 false. */
export async function useChallenge(q: Queryable, challenge: string, lifetimeMs: number): Promise<boolean> {
  await q.query('DELETE FROM core.used_challenge WHERE expires_at < now()')
  const { rowCount } = await q.query(
    `INSERT INTO core.used_challenge (challenge, expires_at) VALUES ($1, now() + $2 * interval '1 millisecond') ON CONFLICT DO NOTHING`,
    [challenge, lifetimeMs],
  )
  return rowCount === 1
}

/** 브라우저가 한 승인. `code`는 숫자의 해시다. */
export type AppApproval = { userId: string; passkeyId: string; epoch: string; signedAt: string; code: string }
/**
 * 브라우저의 승인을 기다리는 요청 하나. 승인하거나 거부한 다음에만 줄이 있다. 줄의 `purpose`(`identifier`)가 다르면 없는 것과 같다.
 * `closed`는 이미 썼다는 뜻이다. 거부한 것은 `denied`다.
 */
export type PendingRequest<Approval> = { approval: Approval | null; wrong: number; closed: boolean | 'denied' }

const PENDING = 'SELECT value FROM core.verification WHERE id = $1 AND identifier = $2 AND expires_at > now()'

export async function findRequest<A>(q: Queryable, purpose: string, id: string): Promise<PendingRequest<A> | null> {
  const { rows } = await q.query<{ value: string }>(PENDING, [id, purpose])
  return rows[0] ? JSON.parse(rows[0].value) : null
}

/** 트랜잭션이 끝날 때까지 같은 요청의 다른 일을 세운다. 없거나 기한이 지났으면 null. */
export async function lockRequest<A>(client: pg.ClientBase, purpose: string, id: string): Promise<PendingRequest<A> | null> {
  const { rows } = await client.query<{ value: string }>(`${PENDING} FOR UPDATE`, [id, purpose])
  return rows[0] ? JSON.parse(rows[0].value) : null
}

/** 줄이 없으면 만들고 `lockRequest`처럼 세운다. 기한이 지난 다른 줄을 치운다. */
export async function openRequest<A>(
  client: pg.ClientBase,
  purpose: string,
  id: string,
  lifetimeMs: number,
): Promise<PendingRequest<A> | null> {
  await client.query('DELETE FROM core.verification WHERE identifier = $1 AND expires_at < now()', [purpose])
  const fresh: PendingRequest<A> = { approval: null, wrong: 0, closed: false }
  await client.query(
    `INSERT INTO core.verification (id, identifier, value, expires_at)
     VALUES ($1, $2, $3, now() + $4 * interval '1 millisecond') ON CONFLICT (id) DO NOTHING`,
    [id, purpose, JSON.stringify(fresh), lifetimeMs],
  )
  return lockRequest(client, purpose, id)
}

export async function saveRequest<A>(client: pg.ClientBase, id: string, request: PendingRequest<A>): Promise<void> {
  await client.query('UPDATE core.verification SET value = $2, updated_at = now() WHERE id = $1', [id, JSON.stringify(request)])
}
