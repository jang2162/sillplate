import type pg from 'pg'
import { v7 as uuidv7 } from 'uuid'
import { DEFAULT_ORG_ID } from '@sillplate/config'
import { placeholderEmail } from './engine.ts'
import { deriveUsername, normalizeUsername, usernameProblem } from './policy.ts'
import * as store from './store.ts'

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
  organizations?: { id: string; role: 'owner' | 'admin' | 'member' | 'guest' }[]
}

export type Adoption = {
  accounts: AdoptedAccount[]
  /** 서비스가 이미 갖고 있던 조직. 주지 않으면 기본 조직을 만든다. */
  organizations?: { id: string; slug: string; name: string; kind?: 'personal' | 'team' }[]
  /** 기본 조직의 이름. */
  organizationName?: string
}

/**
 * 이미 있는 계정을 core로 옮긴다(ADR-0011 「이미 쓰는 서버를 옮기는 법」). `migrate`를 실행하는 로그인의 풀을 준다.
 *
 * **첫째 릴리스 동안에는 `migrate`를 실행할 때마다 부른다.** 그동안 두 표에 함께 쓰므로 옛 표가 늘 맞다. 앞 버전으로 되돌렸다가
 * 다시 올린 서버에서 그사이 바뀐 비밀번호와 이메일을 가져온다. 비밀번호가 달라진 사람의 세션은 끊는다.
 * 그사이 앞 버전에서 **지운** 계정은 지우지 않는다. 되돌린 동안 사람을 내보냈으면 다시 올린 뒤 한 번 더 지워야 한다.
 *
 * 계정이 하나라도 있으면 첫 설정이 끝난 것이 된다. 없으면 아무것도 하지 않는다.
 */
export async function adoptAccounts(pool: pg.Pool, { accounts, organizations, organizationName }: Adoption): Promise<void> {
  if (accounts.length === 0) return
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
    for (const account of accounts) await adoptAccount(client, account, taken)
    await store.completeSetup(client)
  })
}

async function adoptAccount(client: pg.ClientBase, account: AdoptedAccount, taken: Set<string>): Promise<void> {
  const { id, passwordHash, role = 'user' } = account
  const email = account.email?.trim().toLowerCase() || null
  const existing = await store.findById(client, id)
  if (!existing) {
    const wanted = normalizeUsername(account.username ?? '')
    const username = wanted && !usernameProblem(wanted) && !taken.has(wanted) ? wanted : deriveUsername(wanted || email || '', taken)
    taken.add(username)
    await client.query('INSERT INTO core."user" (id, username, name, email, email_sign_in, role) VALUES ($1, $2, $3, $4, $5, $6)', [
      id,
      username,
      account.name?.trim() || username,
      email ?? placeholderEmail(id),
      email !== null,
      role,
    ])
  } else if (email && email !== existing.email) {
    await client.query(
      'UPDATE core."user" SET email = $2, email_sign_in = true, email_verified = false, updated_at = now() WHERE id = $1',
      [id, email],
    )
  }
  if (passwordHash && passwordHash !== existing?.passwordHash) {
    await store.savePassword(client, id, passwordHash)
    await store.deleteSessions(client, id)
  }
  const memberships = account.organizations ?? [{ id: DEFAULT_ORG_ID, role: role === 'admin' ? ('owner' as const) : ('member' as const) }]
  for (const membership of memberships) {
    await client.query(
      'INSERT INTO core.member (id, org_id, user_id, role) VALUES ($1, $2, $3, $4) ON CONFLICT (org_id, user_id) DO NOTHING',
      [uuidv7(), membership.id, id, membership.role],
    )
  }
}
