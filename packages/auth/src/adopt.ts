import type pg from 'pg'
import { DEFAULT_ORG_ID } from '@sillplate/config'
import { placeholderEmail } from './engine.ts'
import { adoptedPasskeyId } from './passkey.ts'
import { deriveUsername, normalizeUsername, usernameProblem } from './policy.ts'
import * as store from './store.ts'
import { textsOf } from './texts.ts'
import type { AuthLanguage } from './texts.ts'

/** 옛 앱에 등록한 패스키. 글자는 모두 base64url이고, 등록할 때 `@simplewebauthn/server`가 준 값 그대로다. */
export type AdoptedPasskey = {
  /** `registrationInfo.credential.id` */
  credentialId: string
  /** `registrationInfo.credential.publicKey` */
  publicKey: string
  counter?: number
  transports?: string[]
  /** 등록할 때 준 `user.id`. 기기가 로그인할 때마다 이 값을 보낸다. 틀리면 그 패스키로 로그인하지 못한다. */
  userHandle: string
  /** 등록한 주소의 호스트(`rpID`). `PUBLIC_URL`의 호스트와 다르면 쓸 수 없다. */
  rpId: string
  name: string
  createdAt?: Date
}

export type AdoptedAccount = {
  /** 옛 표의 ID를 그대로 쓴다. 서비스의 외래 키가 그대로 산다. */
  id: string
  /** 없으면 이메일의 앞부분으로 만든다. */
  username?: string
  /** 옛 앱이 로그인에 쓰던 이메일. 로그인 이름으로만 옮기고 확인된 것으로 보지 않는다. */
  email?: string | null
  name?: string
  role?: 'admin' | 'user'
  /** 저장된 해시 그대로. 꼴은 `createAuth`의 `previous.password`가 읽는다. 비밀번호를 정하지 않은 계정은 null. */
  passwordHash: string | null
  /** 없으면 기본 조직에 넣는다. 관리자는 `owner`, 나머지는 `member`다. */
  organizations?: store.Membership[]
  /**
   * **이 계정을 처음 옮길 때만 넣는다.** 다음부터는 보지 않는다. 여기서 지운 것이 `migrate`를 실행할 때마다 되살아나지 않게 한다.
   * 앞 버전으로 되돌린 동안 등록한 패스키는 그래서 옮기지 않는다. 다시 올린 뒤 새로 등록한다.
   * auth는 지문이나 PIN을 늘 요구한다. 그것이 없는 기기의 패스키는 옮겨도 로그인하지 못한다.
   */
  passkeys?: AdoptedPasskey[]
}

export type Adoption = {
  /** 만든 순서로 준다. 대소문자만 다른 이메일처럼 둘이 겹치면 앞의 계정이 그 이메일을 갖는다. */
  accounts: AdoptedAccount[]
  /** 서비스가 이미 갖고 있던 조직. 주지 않으면 기본 조직을 만든다. */
  organizations?: { id: string; slug: string; name: string; kind?: 'personal' | 'team' }[]
  /** 기본 조직의 이름. */
  organizationName?: string
  /** 이메일이 겹쳐 사용자 이름으로만 로그인하게 된 계정과, 다른 계정의 것이라 옮기지 않은 패스키를 알린다. 기본은 `console.warn`. */
  onWarning?(message: string): void
  /** 경고의 언어. 기본은 `ko`. */
  language?: AuthLanguage
}

/**
 * 이미 있는 계정을 core로 옮긴다(ADR-0011 「이미 쓰는 서버를 옮기는 법」). `migrate`를 실행하는 로그인의 풀을 준다.
 *
 * **첫째 릴리스 동안에는 `migrate`를 실행할 때마다 부른다.** 그동안 두 표에 함께 쓰므로 옛 표가 늘 맞다. 앞 버전으로 되돌렸다가
 * 다시 올린 서버에서 그사이 바뀐 비밀번호와 이메일을 가져온다. 비밀번호가 달라진 사람의 세션은 끊는다.
 * 그사이 앞 버전에서 **지운** 계정은 지우지 않는다. 되돌린 동안 사람을 내보냈으면 다시 올린 뒤 한 번 더 지워야 한다.
 *
 * core의 이메일은 대소문자를 가리지 않고 하나뿐이다. 겹치면 이미 그 이메일을 쓰는 계정이, 없으면 앞의 계정이 갖는다.
 * 나머지는 사용자 이름으로 로그인하고 `onWarning`으로 알린다. 옛 앱의 이메일은 그대로라 앞 버전으로 되돌리면 전처럼 로그인한다.
 *
 * 계정이 하나라도 있으면 첫 설정이 끝난 것이 된다. 없으면 아무것도 하지 않는다.
 */
export async function adoptAccounts(pool: pg.Pool, adoption: Adoption): Promise<void> {
  const { accounts, organizations, organizationName, onWarning = console.warn, language } = adoption
  if (accounts.length === 0) return
  for (const { passkeys = [] } of accounts) for (const key of passkeys) assertPasskey(key)
  const warnings: string[] = []
  await store.inTransaction(pool, async (client) => {
    await store.readInstance(client, { lock: true })
    for (const { id, slug, name, kind = 'team' } of organizations ?? []) {
      await client.query('INSERT INTO core.organization (id, slug, name, kind) VALUES ($1, $2, $3, $4) ON CONFLICT (id) DO NOTHING', [
        id,
        slug,
        name,
        kind,
      ])
    }
    if (!organizations) await store.insertDefaultOrganization(client, organizationName?.trim() || 'Default')

    const taken = new Set((await client.query<{ username: string }>('SELECT username FROM core."user"')).rows.map((r) => r.username))
    const owners = await assignEmails(client, accounts)
    for (const account of accounts) {
      for (const { username, name } of await adoptAccount(client, account, owners, taken)) {
        warnings.push(textsOf(language).passkeyTaken(username, name))
      }
    }
    for (const { id, email } of accounts) {
      const owner = owners.get(normalizeEmail(email) ?? '')
      if (!owner || owner === id) continue
      const [loser, holder] = [await store.findById(client, id), await store.findById(client, owner)]
      warnings.push(textsOf(language).emailTaken(loser?.username ?? id, id, holder?.username ?? owner))
    }
    await store.completeSetup(client)
  })
  // 커밋한 뒤에 알린다. 되돌려진 일을 알리지 않는다.
  for (const warning of warnings) onWarning(warning)
}

const BASE64URL = /^[A-Za-z0-9_-]+$/
/** 잘못 옮긴 패스키는 로그인할 때에야 드러난다. 쓰기 전에 본다. */
function assertPasskey({ credentialId, publicKey, userHandle, name }: AdoptedPasskey): void {
  for (const value of [credentialId, publicKey, userHandle]) {
    if (!BASE64URL.test(value)) throw new TypeError(`패스키 ${name}의 credentialId, publicKey, userHandle은 base64url이어야 합니다.`)
  }
}

const normalizeEmail = (email: string | null | undefined): string | null => email?.trim().toLowerCase() || null

/** 이메일마다 누구의 것인지 정한다. 내놓을 이메일은 여기서 비운다. 둘이 서로 바꾼 것도 차례와 상관없이 옮길 수 있다. */
async function assignEmails(client: pg.ClientBase, accounts: AdoptedAccount[]): Promise<Map<string, string>> {
  const wanted = new Map(accounts.map((a) => [a.id, normalizeEmail(a.email)]))
  const owners = new Map<string, string>()
  const { rows } = await client.query<{ id: string; email: string }>('SELECT id, email FROM core."user"')
  for (const { id, email } of rows) {
    const next = wanted.get(id)
    if (next && next !== email) {
      await client.query('UPDATE core."user" SET email = $2, email_sign_in = false, email_verified = false WHERE id = $1', [
        id,
        placeholderEmail(id),
      ])
    } else {
      owners.set(email, id)
    }
  }
  for (const [id, email] of wanted) if (email && !owners.has(email)) owners.set(email, id)
  return owners
}

/** 다른 계정의 것이라 옮기지 않은 패스키를 돌려준다. */
async function adoptAccount(
  client: pg.ClientBase,
  account: AdoptedAccount,
  owners: ReadonlyMap<string, string>,
  taken: Set<string>,
): Promise<{ username: string; name: string }[]> {
  const refused: { username: string; name: string }[] = []
  const { id, passwordHash, role = 'user' } = account
  const wantedEmail = normalizeEmail(account.email)
  const email = wantedEmail && owners.get(wantedEmail) === id ? wantedEmail : null
  const existing = await store.findById(client, id)
  if (!existing) {
    const wanted = normalizeUsername(account.username ?? '')
    const username = wanted && !usernameProblem(wanted) && !taken.has(wanted) ? wanted : deriveUsername(wanted || wantedEmail || '', taken)
    taken.add(username)
    await client.query('INSERT INTO core."user" (id, username, name, email, email_sign_in, role) VALUES ($1, $2, $3, $4, $5, $6)', [
      id,
      username,
      account.name?.trim() || username,
      email ?? placeholderEmail(id),
      email !== null,
      role,
    ])
    for (const { publicKey, userHandle, counter = 0, transports = [], ...key } of account.passkeys ?? []) {
      const adopted = {
        ...key,
        id: adoptedPasskeyId(userHandle, key.credentialId),
        userId: id,
        publicKey: Buffer.from(publicKey, 'base64url'),
        counter,
        transports,
      }
      if (!(await store.insertPasskey(client, adopted))) refused.push({ username, name: key.name })
    }
  } else if (email && email !== existing.email) {
    await client.query(
      'UPDATE core."user" SET email = $2, email_sign_in = true, email_verified = false, updated_at = now() WHERE id = $1',
      [id, email],
    )
  }
  if (passwordHash && passwordHash !== existing?.passwordHash) {
    await store.lockToEndSessions(client, id)
    await store.savePassword(client, id, passwordHash)
    await store.deleteSessions(client, id)
  }
  const memberships = account.organizations ?? [{ id: DEFAULT_ORG_ID, role: role === 'admin' ? ('owner' as const) : ('member' as const) }]
  for (const membership of memberships) await store.joinOrganization(client, id, membership)
  return refused
}

/**
 * 이미 쓰던 서버로 표시한다. 계정을 만들기 전에도 서비스의 토큰을 받고, 옛 관리자 토큰으로 첫 설정을 할 수 있다.
 *
 * 마이그레이션은 도는 때 `public`에 표가 있는지로 스스로 정하므로 대개 부를 일이 없다. **다른 DB(SQLite 등)에서 데이터를 옮겨 온
 * 서버는 그때 비어 있어 새 서버로 보인다.** 부르지 않으면 누군가 계정을 만들 때까지 쓰던 토큰이 모두 401이다.
 * `migrate`가 데이터를 옮긴 뒤에 부른다. 여러 번 불러도 되고, 첫 설정이 끝났으면 아무것도 하지 않는다.
 */
export async function adoptInstance(pool: pg.Pool): Promise<void> {
  await pool.query('UPDATE core.instance SET adopted_at = now() WHERE adopted_at IS NULL AND setup_completed_at IS NULL')
}
